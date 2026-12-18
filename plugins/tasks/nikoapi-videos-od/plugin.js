// New API task plugin v1 for the NikoAPI gateway. Use the channel's credentials.
const HAPPY = "happywan";
const KLING = "kling-4.5-preview";
const MEDIA = "/api/v1/media/videos/tasks";
const CONTENT = "/api/v3/contents/generations/tasks";
const RATIOS = ["adaptive", "21:9", "16:9", "4:3", "1:1", "3:4", "9:16"];
const RESOLUTIONS = ["480p", "720p", "1080p"];
// OpenAI video clients often send a pixel size instead of ratio/resolution.
// Rows follow RATIOS in order. Only accept shapes we can translate exactly.
const SIZES = {
  "480p": ["adaptive-480p", "1120x480", "854x480", "640x480", "480x480", "480x640", "480x854"],
  "720p": ["adaptive-720p", "1680x720", "1280x720", "960x720", "720x720", "720x960", "720x1280"],
  "1080p": ["adaptive-1080p", "2520x1080", "1920x1080", "1440x1080", "1080x1080", "1080x1440", "1080x1920"],
};
const MODES = ["auto", "reference", "edit", "extend"];
const MB = 1024 * 1024;
const MEDIA_TYPES = {
  first_frame: { type: "image", max: 1, role: "first_frame" },
  last_frame: { type: "image", max: 1, role: "last_frame" },
  reference_image: { type: "image", max: 50, role: "reference_image" },
  reference_video: { type: "video", max: 10, role: "reference_video" },
  reference_audio: { type: "audio", max: 10, role: "reference_audio" },
};
const MIME = {
  image: ["image/jpeg", "image/png", "image/webp", "image/bmp"],
  video: ["video/mp4", "video/quicktime"],
  audio: ["audio/mpeg", "audio/wav"],
};
const MAX_BYTES = { image: 30 * MB, video: 200 * MB, audio: 15 * MB };

const KLING_RESOLUTIONS = ["480p", "1080p"];
const VIDEO_SECONDS = { type: "number", unit: "second", description: { en: "Video generation unit price", zh: "视频生成单价" } };
const OUTPUT_RESOLUTION = { en: "Output video resolution", zh: "输出视频分辨率" };

export const meta = {
  apiVersion: 1,
  key: "nikoapi-videos-od",
  name: "nikoapi-videos-OD",
  icon: "text:NV",
  version: "2.0.0",
  author: { name: "NikoAPI" },
  website: "https://nikoapi.xyz",
  baseUrl: "https://amr-link.open-design.ai",
  description: {
    en: "HappyWan and Kling 4.5 Preview video generation from text or frames, with reference media, editing and extension for HappyWan",
    zh: "HappyWan 和可灵 4.5 Preview 文生视频与首尾帧生成，HappyWan 另支持多模态参考、编辑和延长",
  },
  models: [HAPPY, KLING],
  fetchMode: "per_task",
  protocols: ["openai_video"],
  usageSchema: {
    seconds: VIDEO_SECONDS,
    input_seconds: { type: "number", unit: "second", description: { en: "Reference video unit price", zh: "参考视频单价" } },
    resolution: { enum: RESOLUTIONS, description: OUTPUT_RESOLUTION },
    generate_audio: { type: "boolean", description: { en: "Whether audio is generated", zh: "是否生成音频" } },
  },
  usageExamples: [
    { label: "480p · 5s", facts: { seconds: 5, input_seconds: 0, resolution: "480p", generate_audio: true } },
    { label: "720p · 10s", facts: { seconds: 10, input_seconds: 0, resolution: "720p", generate_audio: true } },
    { label: "1080p · 5s + 3s input", facts: { seconds: 5, input_seconds: 3, resolution: "1080p", generate_audio: false } },
  ],
  usageProfiles: [
    {
      models: [KLING],
      schema: {
        seconds: VIDEO_SECONDS,
        resolution: { enum: KLING_RESOLUTIONS, description: OUTPUT_RESOLUTION },
      },
      examples: [
        { label: "480p · 5s", facts: { seconds: 5, resolution: "480p" } },
        { label: "1080p · 10s", facts: { seconds: 10, resolution: "1080p" } },
      ],
    },
  ],
};

function object(x) {
  return x !== null && typeof x === "object" && !Array.isArray(x);
}
function has(obj, name) {
  return Object.prototype.hasOwnProperty.call(obj, name);
}
function parseDuration(value, model) {
  if (typeof value === "string" && /^(?:-1|\d{1,2})$/.test(value)) value = Number(value);
  if (model === KLING) {
    if (!Number.isInteger(value) || value < 3 || value > 45) throw new Error("Kling duration must be an integer from 3 to 45");
  } else if (!Number.isInteger(value) || (value !== -1 && (value < 2 || value > 45))) {
    throw new Error("HappyWan duration must be -1 or an integer from 2 to 45");
  }
  return value;
}
function bool(value, isForm) {
  if (typeof value === "boolean") return value;
  if (isForm && (value === "true" || value === "false")) return value === "true";
  throw new Error("Audio and watermark switches must be booleans");
}

function parameters(req, isForm, model, media) {
  if (model !== HAPPY && model !== KLING) throw new Error("Unsupported video model");
  if (typeof req.prompt !== "string" || !req.prompt.trim()) throw new Error("A non-empty video prompt is required");
  const kling = model === KLING;
  const requested = has(req, "duration") ? req.duration : req.seconds;
  const duration = parseDuration(requested === undefined ? (kling ? 10 : 5) : requested, model);
  if (has(req, "seconds") && parseDuration(req.seconds, model) !== duration) throw new Error("Conflicting video durations");
  const resolutions = kling ? KLING_RESOLUTIONS : RESOLUTIONS;
  const sizeRes = has(req, "size") ? resolutions.find((res) => SIZES[res].includes(req.size)) : undefined;
  if (has(req, "size") && !sizeRes) throw new Error("Unsupported video pixel size");
  const sizeRatio = sizeRes ? RATIOS[SIZES[sizeRes].indexOf(req.size)] : undefined;
  const ratio = req.ratio ?? req.aspect_ratio ?? sizeRatio ?? (kling && media.length ? "adaptive" : "16:9");
  if (
    !RATIOS.includes(ratio) ||
    (has(req, "ratio") && ratio !== req.ratio) ||
    (has(req, "aspect_ratio") && ratio !== req.aspect_ratio) ||
    (sizeRatio && ratio !== sizeRatio)
  )
    throw new Error("Unsupported or conflicting video aspect ratio");
  const defaultResolution = sizeRes || (kling ? "1080p" : "720p");
  const resolution = typeof req.resolution === "string" ? req.resolution.toLowerCase() : req.resolution === undefined ? defaultResolution : "";
  if (!resolutions.includes(resolution) || (sizeRes && resolution !== sizeRes)) throw new Error("Unsupported or conflicting video resolution");
  const watermark = has(req, "watermark") ? bool(req.watermark, isForm) : false;
  const values = { model, prompt: req.prompt.trim(), duration, ratio, resolution, watermark };
  if (kling) {
    if (has(req, "generate_audio") || has(req, "enable_audio") || has(req, "omni_reference_task_type"))
      throw new Error("Kling does not accept audio or reference mode settings");
    if (media.length ? ratio !== "adaptive" : ratio === "adaptive") throw new Error("Use adaptive ratio only for Kling frame input");
    return values;
  }
  const mode = req.omni_reference_task_type ?? "auto";
  if (!MODES.includes(mode)) throw new Error("Invalid HappyWan task mode");
  if (mode === "edit" && (duration !== -1 || ratio !== "adaptive")) throw new Error("Video editing requires adaptive ratio and duration -1");
  const audio = has(req, "generate_audio") ? bool(req.generate_audio, isForm) : has(req, "enable_audio") ? bool(req.enable_audio, isForm) : true;
  if (has(req, "enable_audio") && audio !== bool(req.enable_audio, isForm)) throw new Error("Conflicting audio switches");
  values.generate_audio = audio;
  if (mode !== "auto") values.omni_reference_task_type = mode;
  return values;
}

function checkAssets(assets, params) {
  const mode = params.omni_reference_task_type || "auto";
  const counts = {};
  for (const item of assets) {
    const role = item.field;
    if (!has(MEDIA_TYPES, role)) throw new Error("Unsupported video file field");
    counts[role] = (counts[role] || 0) + 1;
    if (counts[role] > MEDIA_TYPES[role].max) throw new Error("Too many video assets for " + role);
  }
  const frames = counts.first_frame || counts.last_frame;
  const references = counts.reference_image || counts.reference_audio || counts.reference_video;
  if (params.model === KLING) {
    if (references) throw new Error("Kling accepts only first_frame and last_frame");
    return;
  }
  if (counts.last_frame && !counts.first_frame) throw new Error("Add a first frame before a last frame");
  if (frames && (references || mode !== "auto")) throw new Error("First/last frames cannot be combined with reference media");
  if (mode === "reference" && !references) throw new Error("Reference mode requires media");
  if ((mode === "edit" || mode === "extend") && counts.reference_video !== 1) throw new Error("Editing and extending require one source video");
}

function fileAsset(file, model) {
  const field = file?.field === "input_reference" ? "first_frame" : file?.field;
  if (!object(file) || !has(MEDIA_TYPES, field) || !file.ref) throw new Error("Unsupported video upload");
  if (model === KLING && file.mimeType !== "image/png" && file.mimeType !== "image/jpeg") throw new Error("Kling requires a JPEG or PNG frame");
  const type = MEDIA_TYPES[field].type;
  if (!MIME[type].includes(file.mimeType)) throw new Error("Unsupported " + type + " format");
  if (!Number.isSafeInteger(file.size) || file.size < 1 || file.size > MAX_BYTES[type]) throw new Error("Invalid " + type + " size");
  return { field, value: { __fileRef: file.ref, encoding: "dataUrl", mimeType: file.mimeType, maxBytes: MAX_BYTES[type] } };
}

// HappyWan HTTPS references use the content endpoint. The gateway
// never fetches a client-supplied media URL or forwards its key to one.
function urlAsset(field, input) {
  const type = MEDIA_TYPES[field].type;
  const key = type + "_url";
  if (object(input)) {
    if (Object.keys(input).length !== 1 || !has(input, key)) throw new Error("Expected a " + key + " reference");
    input = input[key];
  }
  if (typeof input !== "string" || input.length > 8192 || !/^https:\/\/[a-z0-9.-]+(?::443)?(?:[/?][^\s#\\]*)?$/i.test(input))
    throw new Error("Use a public HTTPS media URL or a multipart file");
  return { field, value: input };
}

const VALUE_FIELDS = [
  "model",
  "prompt",
  "seconds",
  "duration",
  "size",
  "ratio",
  "aspect_ratio",
  "resolution",
  "generate_audio",
  "enable_audio",
  "watermark",
  "omni_reference_task_type",
];
const URL_FIELDS = {
  input_reference: "first_frame",
  first_frame: "first_frame",
  last_frame: "last_frame",
  reference_images: "reference_image",
  reference_audios: "reference_audio",
};

function decode(ctx) {
  const body = ctx.body || {};
  const form = body.kind === "multipart";
  const request = form ? body.fields : body.value;
  if ((!form && body.kind !== "json") || !object(request)) throw new Error("Use JSON or multipart form data for video generation");
  const values = {};
  const media = [];
  for (const key of Object.keys(request)) {
    if (VALUE_FIELDS.includes(key)) {
      if (form && (!Array.isArray(request[key]) || request[key].length !== 1)) throw new Error("Duplicate video field " + key);
      values[key] = form ? request[key][0] : request[key];
    } else if (!form && has(URL_FIELDS, key)) {
      const list = key.startsWith("reference_") ? request[key] : [request[key]];
      if (!Array.isArray(list) || !list.length || list.length > MEDIA_TYPES[URL_FIELDS[key]].max) throw new Error("Invalid HappyWan references");
      for (const input of list) media.push(urlAsset(URL_FIELDS[key], input));
    } else if (key === "reference_videos") {
      // A remote video can change after preflight. Never let it bypass the
      // server-side duration check by accepting a client-declared duration.
      throw new Error("Upload the original video in the multipart reference_video field");
    } else throw new Error("Unsupported video parameter");
  }
  const model = ctx.model || values.model;
  if (!model || (has(values, "model") && model !== values.model)) throw new Error("Conflicting video models");
  // Keep the client's alias on the pin. Shape and price the selected channel model.
  const target = ctx.upstreamModel || model;
  if (target === KLING && media.length) throw new Error("Upload Kling frames as multipart JPEG or PNG files");
  if (form) for (const file of body.files || []) media.push(fileAsset(file, target));
  const params = parameters(values, form, target, media);
  checkAssets(media, params);
  if (media[0]?.field === "last_frame") media.reverse();
  const action = media.some((x) => x.field.startsWith("reference_")) ? "reference_to_video" : media.length ? "image_to_video" : "text_to_video";
  return { kind: "submit", model, action, requestBody: { params, media } };
}

function origin(ctx) {
  const host = String(ctx.baseUrl || "").replace(/\/+$/, "");
  if (!/^https:\/\/(?:amr-link|amr-api)\.open-design\.ai$/i.test(host)) throw new Error("Use the default video channel base URL");
  return host;
}
function authorization(ctx) {
  if (!ctx.apiKey) throw new Error("Missing video channel key");
  return { Authorization: "Bearer " + ctx.apiKey };
}
function validId(value) {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,255}$/.test(value);
}
function taskPath(ctx, id) {
  if (!validId(id)) throw new Error("Invalid video task ID");
  return origin(ctx) + (ctx.state?.api === "content" ? CONTENT : MEDIA) + "/" + encodeURIComponent(id);
}

function submission(ctx) {
  const req = ctx.requestBody;
  if (ctx.action === "remix" || !object(req) || !object(req.params) || !Array.isArray(req.media)) throw new Error("Invalid video task");
  const model = ctx.upstreamModel || ctx.model;
  if (model !== req.params.model) throw new Error("Conflicting channel and request video models");
  const params = parameters(req.params, false, model, req.media);
  checkAssets(req.media, params);
  // The NikoAPI host accepts file handles and commits them via Media uploads.
  // Standalone v1 plugin hosts also support the official Content endpoint,
  // which uses typed URLs or host-inlined multipart data URLs.
  const inline = req.media.length > 0 && !req.signedUploads;
  if (inline) {
    if (params.model === KLING) throw new Error("Kling frames require a gateway with signed video uploads enabled");
    if (
      req.media.length > 5 ||
      req.media.filter((m) => m.field === "reference_video").length > 1 ||
      req.media.filter((m) => m.field === "reference_audio").length > 1
    )
      throw new Error("HappyWan Content supports up to 5 files, including one video and one audio track");
    if (params.duration > 30) throw new Error("HappyWan Content supports up to 30 seconds");
    // The inline request is base64 encoded. Leave room for the JSON envelope.
    const bytes = (ctx.files || []).reduce((sum, f) => sum + 4 * Math.ceil(f.size / 3), 0);
    if (bytes + 65536 > 50 * MB) throw new Error("HappyWan Content media exceeds the inline request limit");
  }
  return { params, media: req.media, inline, videoSeconds: req.signedUploads?.videoSeconds ?? 0 };
}

export function buildSubmitRequest(ctx) {
  const { params, media, inline } = submission(ctx);
  const headers = authorization(ctx);
  headers["Content-Type"] = "application/json";
  headers["Idempotency-Key"] = validId(ctx.publicTaskId) && ctx.publicTaskId.length <= 128 ? ctx.publicTaskId : utils.uuid();
  if (inline) {
    const content = [{ type: "text", text: params.prompt }];
    for (const item of media) {
      const spec = MEDIA_TYPES[item.field],
        type = spec.type + "_url";
      content.push({ type, [type]: { url: item.value }, role: spec.role });
    }
    delete params.prompt;
    params.content = content;
  }
  return { url: origin(ctx) + (inline ? CONTENT : MEDIA), method: "POST", headers, body: params };
}

const STATES = {
  queued: "QUEUED",
  created: "QUEUED",
  submitted: "QUEUED",
  pending: "QUEUED",
  processing: "IN_PROGRESS",
  running: "IN_PROGRESS",
  in_progress: "IN_PROGRESS",
  generating: "IN_PROGRESS",
  succeeded: "SUCCESS",
  completed: "SUCCESS",
  success: "SUCCESS",
  failed: "FAILURE",
  failure: "FAILURE",
  cancelled: "FAILURE",
  canceled: "FAILURE",
  expired: "FAILURE",
};
const PUBLIC_STATUS = { NOT_START: "queued", SUBMITTED: "queued", QUEUED: "queued", IN_PROGRESS: "in_progress", SUCCESS: "completed", FAILURE: "failed" };
function statusOf(value) {
  const name = typeof value === "string" ? value.toLowerCase() : "";
  return has(STATES, name) ? STATES[name] : "UNKNOWN";
}
function failure(body) {
  const code = body?.error?.code || body?.error_code || body?.error || "";
  if (body?.status === "cancelled" || body?.status === "canceled") return "视频任务已取消";
  if (body?.status === "expired") return "视频任务已过期";
  if (typeof code === "string" && /safety|content_filter|moderation|policy|sensitive/i.test(code)) return "素材或提示词未通过内容审核";
  if (code === "invalid_request") return "请检查素材、生成方式和时长";
  return "视频生成失败，请查看任务日志";
}
function number(value) {
  if (typeof value === "string" && /^\d{1,13}(?:\.\d{1,9})?$/.test(value)) value = Number(value);
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}
function progress(value) {
  const n = number(typeof value === "string" ? value.replace(/%$/, "") : value);
  return n <= 100 ? n : undefined;
}
function outputDuration(body, model) {
  for (const raw of [
    body?.usage?.output_seconds,
    body?.usage?.output_video_duration,
    body?.usage?.duration,
    body?.output?.duration,
    body?.duration,
    body?.seconds,
    body?.duration_seconds,
  ]) {
    const value = number(raw);
    if (value <= 45 && (model === KLING ? Number.isInteger(value) && value >= 3 : value >= 2)) return value;
  }
  return undefined;
}

export function parseSubmitResponse(ctx, response) {
  const body = response.body || {};
  const id = body.task_id || body.id;
  if (!validId(id)) throw new Error("Missing or invalid video task ID");
  const { params, inline, media } = submission(ctx);
  const data = { ratio: params.ratio, resolution: params.resolution, watermark: params.watermark };
  if (params.model === HAPPY) data.generate_audio = params.generate_audio;
  if (params.duration > 0) data.duration = params.duration;
  return {
    taskId: id,
    taskData: data,
    state: { api: inline ? "content" : "media", hasVideo: media.some((m) => m.field === "reference_video") },
  };
}
export function buildQueryRequest(ctx) {
  return { url: taskPath(ctx, ctx.taskId), method: "GET", headers: authorization(ctx) };
}
export function parseTaskResult(_ctx, body) {
  const status = statusOf(body?.status);
  const result = { status };
  const percent = progress(body?.progress);
  if (percent > 0 && percent < 100) result.progress = percent + "%";
  if (status === "FAILURE") result.reason = failure(body);
  if (status === "UNKNOWN") result.reason = "Unrecognized video task status";
  return result;
}

// Per-second pricing is configured by the administrator. Never multiply
// input seconds by output seconds on installations using legacy ratios.
export function extractUsage(ctx) {
  const { params, inline, videoSeconds } = submission(ctx);
  const seconds = params.duration === -1 ? (inline ? 30 : 45) : Math.max(5, params.duration);
  if (!Number.isFinite(videoSeconds) || videoSeconds < 0 || videoSeconds + seconds > 3600) throw new Error("Invalid reference duration");
  if (ctx.usagePurpose === "billing_ratios") return { seconds: seconds + videoSeconds };
  if (params.model === KLING) return { seconds, resolution: params.resolution };
  return { seconds, input_seconds: videoSeconds, resolution: params.resolution, generate_audio: params.generate_audio };
}
export function extractUsageOnComplete(ctx, result, body) {
  if (result?.status !== "SUCCESS" && statusOf(body?.status) !== "SUCCESS") return null;
  const facts = {};
  const seconds = outputDuration(body, ctx.upstreamModel || ctx.model);
  if (seconds !== undefined) facts.seconds = Math.max(5, seconds);
  if (ctx.state?.hasVideo) {
    const input = number(body?.usage?.input_seconds ?? body?.usage?.input_video_duration ?? body?.input_video_seconds);
    if (input > 0 && input <= 3600) facts.input_seconds = input;
  }
  return Object.keys(facts).length ? facts : null;
}
export function listArtifacts(task) {
  return task.status === "SUCCESS" ? [{ key: "video", type: "video", mimeType: "video/mp4" }] : [];
}

export function buildContentRequest(ctx) {
  if (ctx.artifactKey !== "video") throw new Error("artifact_not_found");
  const method = ctx.clientRequest?.method === "HEAD" ? "HEAD" : "GET";
  const url = taskPath(ctx, ctx.upstreamTaskId) + "/content";
  const headers = authorization(ctx);
  // Media may redirect to a signed CDN. Ask for headers first and hand the
  // URL to the gateway's credentialless fetcher. Never expose it in task data.
  if (typeof utils !== "undefined" && typeof utils.fetch === "function") {
    let probe;
    try {
      probe = utils.fetch({ url, method: "HEAD", headers });
      if ([403, 404, 405, 501].includes(probe.status))
        probe = utils.fetch({ url, method: "GET", headers: { ...headers, Range: "bytes=0-0" }, responseType: "bytes" });
    } catch {
      // No fetcher in dry runs, or server did not support HEAD/Range.
    }
    if ([301, 302, 303, 307, 308].includes(probe?.status)) {
      const target = probe.headers?.Location ?? probe.headers?.location;
      if (typeof target === "string" && /^https:\/\/[a-z0-9.-]+(?::443)?\/[^\s#\\]*$/i.test(target)) return { url: target, method, credentialless: true };
    }
  }
  return { url, method, headers };
}

export const protocols = {
  openai_video: {
    decodeRequest: decode,
    render(ctx, task) {
      const data = task.data || {};
      const status = PUBLIC_STATUS[task.status] || "queued";
      // Expose only gateway IDs and scalar result fields. The raw response
      // may contain vendor IDs, user prompts and time-limited download URLs.
      const model = task.model || ctx.model || (data.model === KLING ? KLING : HAPPY);
      const target = ctx.upstreamModel || (data.model === KLING ? KLING : model);
      const out = { object: "video", id: task.task_id, model, status };
      const seconds = outputDuration(data, target);
      if (seconds !== undefined) out.seconds = seconds;
      if ((target === KLING ? KLING_RESOLUTIONS : RESOLUTIONS).includes(data.resolution)) out.resolution = data.resolution;
      if (RATIOS.includes(data.ratio)) out.ratio = data.ratio;
      if (out.resolution && out.ratio) out.size = SIZES[out.resolution][RATIOS.indexOf(out.ratio)];
      if (target !== KLING && typeof data.generate_audio === "boolean") out.generate_audio = data.generate_audio;
      if (typeof data.watermark === "boolean") out.watermark = data.watermark;
      if (status === "failed") out.error = { code: "video_generation_failed", message: failure(data) };
      return out;
    },
  },
};
