// Standalone Apps Script web app. Deploy as the owner of the configured media folder.
const SCHEDULER_MEDIA_TYPES = new Set(['image/jpeg', 'image/png', 'video/mp4', 'video/quicktime']);
const SCHEDULER_MAX_BYTES = 12 * 1024 * 1024;
const SCHEDULER_MAX_IMAGES = 10;
const SCHEDULER_MAKE_URL = /^https:\/\/hook\.[a-z0-9.-]*make\.com\/[a-zA-Z0-9_-]+$/;

function doPost(event) {
  try {
    const properties = PropertiesService.getScriptProperties();
    const config = properties.getProperties();
    if (!SCHEDULER_MAKE_URL.test(config.YMS_MAKE_WEBHOOK_URL || '') ||
        !config.YMS_MAKE_WEBHOOK_KEY || !config.YMS_GOOGLE_CLIENT_ID ||
        !config.YMS_ALLOWED_EMAILS || !config.YMS_MEDIA_FOLDER_ID) {
      return schedulerReply({ status: 'rejected', message: '排程服務尚未完成設定。' });
    }
    const body = event?.postData?.contents || '';
    if (body.length > Math.ceil(SCHEDULER_MAX_BYTES * 4 / 3) + 32768) {
      return schedulerReply({ status: 'rejected', message: '素材總容量超過 12 MB。' });
    }
    let request;
    try { request = JSON.parse(body); }
    catch (_) { return schedulerReply({ status: 'rejected', message: '無法讀取排程資料。' }); }

    const authorization = schedulerAuthorize(request?.token, config);
    if (authorization.message) return schedulerReply({ status: 'rejected', message: authorization.message });
    const { email } = authorization;

    if (request.action === 'list') {
      try { return schedulerReply(schedulerListPosts(config)); }
      catch (_) { return schedulerReply({ status: 'rejected', message: '暫時無法讀取排程清單。' }); }
    }

    const validation = schedulerValidate(request);
    if (validation.message) return schedulerReply({ status: 'rejected', message: validation.message });

    const suffix = email + '_' + request.requestId;
    const key = 'YMS_POST_' + suffix;
    const captionKey = 'YMS_CAPTION_' + suffix;
    const lock = LockService.getScriptLock();
    if (!lock.tryLock(5000)) return schedulerReply({ status: 'rejected', message: '排程服務忙碌，請再試一次。' });
    try {
      const prior = properties.getProperty(key);
      if (prior) {
        const receipt = JSON.parse(prior);
        if (receipt.post) receipt.post = schedulerStoredPost(suffix, receipt.post, properties.getProperty(captionKey));
        return schedulerReply(receipt);
      }
      properties.setProperty(key, JSON.stringify({ status: 'unknown', message: '這筆排程已在處理，請先到 Metricool 確認。' }));
    } finally {
      lock.releaseLock();
    }

    const files = [];
    let sent = false;
    try {
      const folder = DriveApp.getFolderById(config.YMS_MEDIA_FOLDER_ID);
      const imageUrls = validation.blobs.map((blob, index) => {
        const file = folder.createFile(blob.setName(request.requestId + '-' + (index + 1) + ({'image/jpeg':'.jpg','image/png':'.png','video/mp4':'.mp4','video/quicktime':'.mov'}[blob.getContentType()])));
        files.push(file);
        file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
        const url = 'https://drive.google.com/uc?export=download&id=' + encodeURIComponent(file.getId()) +
          (file.getResourceKey() ? '&resourcekey=' + encodeURIComponent(file.getResourceKey()) : '');
        const asset = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
        const contentType = Object.entries(asset.getHeaders()).find(([name]) => name.toLowerCase() === 'content-type')?.[1] || '';
        if (asset.getResponseCode() !== 200 || String(contentType).split(';')[0].toLowerCase() !== blob.getContentType()) {
          throw Error('Drive 素材連結無法直接下載。');
        }
        return url;
      });
      if (Date.parse(request.scheduledAt) <= Date.now()) throw Error('排程時間已到，請重新選擇。');
      sent = true;
      const result = UrlFetchApp.fetch(config.YMS_MAKE_WEBHOOK_URL, {
        method: 'post',
        contentType: 'application/json',
        headers: { 'x-make-apikey': config.YMS_MAKE_WEBHOOK_KEY },
        payload: JSON.stringify(schedulerMakePayload(request, imageUrls)),
        muteHttpExceptions: true,
        followRedirects: false
      });
      const status = result.getResponseCode();
      if (status === 401 || status === 403) {
        sent = false;
        throw Error('Make 拒絕排程請求，請檢查 webhook 授權。');
      }
      if (status < 200 || status >= 300) throw Error();
      const postId = schedulerConfirmedPostId(result.getContentText(), request);
      if (!postId) throw Error();
      const confirmed = { status: 'scheduled', postId, post: {
        id: postId,
        scheduledAt: request.scheduledAt,
        networks: request.networks
      } };
      // Plain text keeps even a 2,200-character UTF-8 caption within one property.
      properties.setProperties({ [key]: JSON.stringify(confirmed), [captionKey]: request.caption });
      return schedulerReply({ ...confirmed, post: schedulerStoredPost(suffix, confirmed.post, request.caption) });
    } catch (error) {
      if (!sent) {
        files.forEach(file => {
          try { file.setSharing(DriveApp.Access.PRIVATE, DriveApp.Permission.NONE); } catch (_) {}
        });
        properties.deleteProperty(key);
        return schedulerReply({ status: 'rejected', message: error.message || '圖片尚未送出，請再試一次。' });
      }
      return schedulerReply({ status: 'unknown', message: '未收到 Metricool 的排程確認。請先到 Planner 核對，避免重複刊登。' });
    }
  } catch (_) {
    return schedulerReply({ status: 'unknown', message: '服務未回傳確認。請先到 Metricool 核對再重新送出。' });
  }
}

function schedulerListPosts(config) {
  const now = Date.now();
  const localPosts = Object.keys(config).filter(key => key.startsWith('YMS_POST_'))
    .flatMap(key => {
      const { post } = JSON.parse(config[key]);
      const suffix = key.slice('YMS_POST_'.length);
      return post ? [schedulerStoredPost(suffix, post, config['YMS_CAPTION_' + suffix])] : [];
    });
  const listUrl = config.YMS_MAKE_LIST_WEBHOOK_URL;
  if (!listUrl) return { status: 'listed', source: 'dashboard', posts: schedulerUpcomingPosts(localPosts, now) };
  if (!SCHEDULER_MAKE_URL.test(listUrl) || listUrl === config.YMS_MAKE_WEBHOOK_URL) {
    return { status: 'rejected', message: '排程清單的 Make 端點設定有誤。' };
  }
  const taipeiDate = timestamp =>
    Utilities.formatDate(new Date(timestamp), 'Asia/Taipei', "yyyy-MM-dd'T'HH:mm:ss") + '+08:00';
  const today = taipeiDate(now).slice(0, 10);
  const month = today.slice(0, 7);
  const historyStart = taipeiDate(now - 90 * 86400000).slice(0, 10) + 'T00:00:00+08:00';
  const historyEnd = today + 'T23:59:59+08:00';
  const makeRequest = ([fromDate, toDate]) => ({
    url: listUrl,
    method: 'post',
    contentType: 'application/json',
    headers: { 'x-make-apikey': config.YMS_MAKE_LIST_WEBHOOK_KEY || config.YMS_MAKE_WEBHOOK_KEY },
    payload: JSON.stringify({ fromDate, toDate, timezone: 'Asia/Taipei' }),
    muteHttpExceptions: true,
    followRedirects: false
  });
  const scheduledById = new Map(localPosts.map(post => [post.id, post.scheduledBy]));
  const parse = response => {
    if (response.getResponseCode() !== 200) return null;
    try {
      const data = JSON.parse(response.getContentText())?.data;
      if (!Array.isArray(data)) return null;
      return data.flatMap(post => {
        if (!post?.id || post.draft === true || !Array.isArray(post.providers)) return [];
        const scheduledAt = schedulerTaipeiPublicationDate(post.publicationDate);
        if (!scheduledAt) return [];
        return [{
          id: String(post.id),
          caption: String(post.text || ''),
          scheduledBy: scheduledById.get(String(post.id)) || String(post.creatorUserMail || ''),
          scheduledAt,
          draft: post.draft,
          providers: post.providers
        }];
      });
    } catch (_) {
      return null;
    }
  };
  const readRange = range => {
    const { url, ...options } = makeRequest(range);
    try {
      return parse(UrlFetchApp.fetch(url, options));
    } catch (_) {
      return null;
    }
  };
  const selectNetworks = (post, statuses) => {
    const { providers, draft, ...details } = post;
    return { ...details, networks: [...new Set(providers.filter(provider =>
      typeof provider?.network === 'string' && provider.network && statuses.includes(String(provider.status).trim().toUpperCase())
    ).map(provider => provider.network))] };
  };
  const future = readRange([taipeiDate(now), taipeiDate(now + 90 * 86400000)]);
  const scheduled = future?.filter(post => post.draft === false).map(post => selectNetworks(post, ['PENDING', 'SCHEDULED']));
  const publishedInRange = posts => posts?.map(post => selectNetworks(post, ['PUBLISHED'])).filter(post =>
    post.networks.length && Date.parse(post.scheduledAt) <= now
  );
  const history = publishedInRange(readRange([historyStart, historyEnd]));
  const thisMonth = history?.some(post => post.scheduledAt.startsWith(month + '-')) ? null :
    publishedInRange(readRange([month + '-01T00:00:00+08:00', historyEnd]));
  const byId = new Map();
  for (const post of [...(history || []), ...(thisMonth || [])]) {
    const previous = byId.get(post.id);
    byId.set(post.id, previous ? { ...post, networks: [...new Set([...previous.networks, ...post.networks])] } : post);
  }
  const published = Array.from(byId.values()).sort((a, b) => Date.parse(b.scheduledAt) - Date.parse(a.scheduledAt));
  const used = published.filter(post => post.scheduledAt.startsWith(month + '-'))
    .reduce((total, post) => total + post.networks.length, 0);
  return {
    status: 'listed',
    source: scheduled ? 'metricool' : 'dashboard',
    posts: schedulerUpcomingPosts(scheduled || localPosts, now),
    published: history || thisMonth ? published.slice(0, 5) : null,
    usage: used ? { month, used } : null
  };
}

function schedulerTaipeiPublicationDate(publicationDate) {
  const raw = publicationDate?.dateTime;
  if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:?\d{2})?$/.test(raw)) return null;
  const zone = publicationDate.timezone;
  let timestamp;
  if (/(?:Z|[+-]\d{2}:?\d{2})$/.test(raw)) timestamp = Date.parse(raw);
  else if (zone === 'Asia/Taipei') timestamp = Date.parse(raw + '+08:00');
  else if (zone) {
    const local = raw.length === 16 ? raw + ':00' : raw.slice(0, 19);
    try {
      timestamp = Utilities.parseDate(local, zone, "yyyy-MM-dd'T'HH:mm:ss").getTime();
    } catch (_) {
      return null;
    }
  }
  return Number.isFinite(timestamp) ?
    Utilities.formatDate(new Date(timestamp), 'Asia/Taipei', "yyyy-MM-dd'T'HH:mm:ss") + '+08:00' : null;
}

function schedulerStoredPost(suffix, post, fullCaption) {
  const savedCaption = String(post.caption || '');
  return {
    ...post,
    caption: fullCaption ?? savedCaption,
    captionTruncated: fullCaption == null && savedCaption.length === 240,
    scheduledBy: suffix.slice(0, suffix.lastIndexOf('_'))
  };
}

function schedulerUpcomingPosts(posts, now) {
  return posts.filter(post => Number.isFinite(Date.parse(post.scheduledAt)) &&
    Date.parse(post.scheduledAt) > now && post.networks.some(network => ['instagram', 'threads'].includes(network))
  ).sort((a, b) => Date.parse(a.scheduledAt) - Date.parse(b.scheduledAt)).slice(0, 100);
}

function schedulerConfirmedPostId(responseBody, request) {
  const post = JSON.parse(responseBody)?.data;
  if (!post || !Number.isSafeInteger(post.id) || post.id <= 0 ||
      post.text !== request.caption || post.draft !== false || post.autoPublish !== true ||
      post.publicationDate?.timezone !== 'Asia/Taipei' ||
      post.publicationDate.dateTime !== request.scheduledAt.slice(0, -6) ||
      !Array.isArray(post.providers) || post.providers.length !== request.networks.length ||
      !Array.isArray(post.media) || post.media.length !== request.images.length ||
      post.media.some(url => typeof url !== 'string' || !/^https:\/\//i.test(url))) return '';
  return request.networks.every(network => post.providers.some(provider =>
    provider?.network === network && ['PENDING', 'SCHEDULED'].includes(provider.status)
  )) ? String(post.id) : '';
}

function schedulerMakePayload(request, imageUrls) {
  const { requestId, caption, scheduledAt, networks } = request;
  return {
    requestId,
    caption,
    scheduledAt,
    networks,
    imageUrls,
    info: JSON.stringify({
      text: caption,
      providers: networks.map(network => ({ network })),
      media: imageUrls,
      publicationDate: { dateTime: scheduledAt.slice(0, -6), timezone: 'Asia/Taipei' },
      ...(request.images.length===1 && request.images[0].type.startsWith('video/') && networks.includes('instagram') ? { instagramData: { type: 'REEL' } } : {}),
      autoPublish: true,
      draft: false
    })
  };
}

function schedulerAuthorize(token, config) {
  const expired = { message: 'Google 登入已失效，請登出 Dashboard 再登入。' };
  const unavailable = { message: '暫時無法驗證 Google 登入，請稍後再試。' };
  const unverified = { message: 'Google 未回傳已驗證的信箱，請重新登入並授予帳號資料權限。' };
  if (typeof token !== 'string' || !/^[A-Za-z0-9._~+\/-]{20,2048}={0,2}$/.test(token)) return expired;

  try {
    const info = UrlFetchApp.fetch('https://oauth2.googleapis.com/tokeninfo?access_token=' + encodeURIComponent(token), { muteHttpExceptions: true });
    const status = info.getResponseCode();
    if (status === 400 || status === 401) return expired;
    if (status !== 200) return unavailable;

    const identity = JSON.parse(info.getContentText());
    const client = String(config.YMS_GOOGLE_CLIENT_ID).trim();
    const audience = identity.aud ?? identity.audience;
    const presenter = identity.azp ?? identity.issued_to;
    if ((audience ?? presenter) !== client || (presenter && presenter !== client)) {
      return { message: '排程服務的 Google OAuth 用戶端設定與 Dashboard 不符，請檢查 YMS_GOOGLE_CLIENT_ID。' };
    }

    let profile = identity;
    let verified = profile.email_verified ?? profile.verified_email;
    if (!profile.email || verified === undefined) {
      const user = UrlFetchApp.fetch('https://openidconnect.googleapis.com/v1/userinfo', {
        headers: { Authorization: 'Bearer ' + token },
        muteHttpExceptions: true
      });
      if (user.getResponseCode() === 401) return expired;
      if (user.getResponseCode() === 403) return unverified;
      if (user.getResponseCode() !== 200) return unavailable;
      profile = JSON.parse(user.getContentText());
      verified = profile.email_verified ?? profile.verified_email;
    }
    const email = String(profile.email || '').trim().toLowerCase();
    if (!email || (verified !== true && verified !== 'true')) return unverified;

    const allowedEmails = String(config.YMS_ALLOWED_EMAILS).trim().toLowerCase().split(/[\s,，;；]+/);
    return allowedEmails.includes(email)
      ? { email }
      : { message: '這個 Google 帳號未列在排程允許名單，請檢查 YMS_ALLOWED_EMAILS。' };
  } catch (_) {
    return unavailable;
  }
}

function schedulerValidate(request) {
  const { requestId, caption, scheduledAt, networks, images } = request;
  if (typeof requestId !== 'string' || !/^[a-f0-9-]{36}$/.test(requestId) ||
      typeof caption !== 'string' || !caption.trim() || Array.from(caption).length > 2200 ||
      !Array.isArray(networks) || !networks.length || networks.length !== new Set(networks).size ||
      networks.some(network => network !== 'instagram' && network !== 'threads')) {
    return { message: '請檢查文案和發布平台。' };
  }
  if (networks.includes('threads') && (Array.from(caption).length > 500 || /(?:https?:\/\/|www\.)/i.test(caption))) {
    return { message: 'Threads 文案最多 500 字元，且請移除外部連結。' };
  }
  const epoch = Date.parse(scheduledAt);
  if (typeof scheduledAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00\+08:00$/.test(scheduledAt) ||
      !Number.isFinite(epoch) || epoch <= Date.now() ||
      Utilities.formatDate(new Date(epoch), 'Asia/Taipei', "yyyy-MM-dd'T'HH:mm:ss") + '+08:00' !== scheduledAt) {
    return { message: '請選擇有效且尚未到期的台灣時間。' };
  }
  if (!Array.isArray(images) || !images.length || images.length > SCHEDULER_MAX_IMAGES) {
    return { message: '請加入 1 至 10 個素材。' };
  }
  let bytesTotal = 0;
  const blobs = [];
  for (const image of images) {
    if (!SCHEDULER_MEDIA_TYPES.has(image?.type) || typeof image.base64 !== 'string') {
      return { message: '素材需為 JPG、PNG、MP4 或 MOV。' };
    }
    let bytes;
    try { bytes = Utilities.base64Decode(image.base64); }
    catch (_) { return { message: '有一個素材無法讀取。' }; }
    const video=image.type.startsWith('video/');
    const signature=video?[102,116,121,112]:image.type==='image/jpeg'?[255,216,255]:[137,80,78,71,13,10,26,10];
    const offset=video?4:0;
    if (bytes.length < (video?12:signature.length) || !signature.every((value,index)=>(bytes[index+offset]&255)===value)) {
      return { message: '有一個素材的內容與檔案格式不符。' };
    }
    bytesTotal += bytes.length;
    if (bytesTotal > SCHEDULER_MAX_BYTES) return { message: '圖片總容量超過 12 MB。' };
    blobs.push(Utilities.newBlob(bytes, image.type));
  }
  return { blobs };
}

function schedulerReply(data) {
  return ContentService.createTextOutput(JSON.stringify(data)).setMimeType(ContentService.MimeType.JSON);
}
