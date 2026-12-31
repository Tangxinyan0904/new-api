// On H3 one job costs one generation, including a two-part long video.
// Keep this model separate from Hailuo's per-second MiniMax-H3.
const MODEL = "minimax-h3-studio";
const ORIGIN = "https://h3.coolhs.com";
const JOBS = ORIGIN + "/api/v1/jobs";
const PRESETS = {
  reference: { en: "General", zh: "全能参考" },
  tail_frame: { en: "Keyframes", zh: "首尾过渡" },
  plus_30: { en: "Long video", zh: "分段长片" },
  martial_arts: { en: "Martial arts", zh: "武打动作" },
  mood_film: { en: "Mood film", zh: "氛围短片" },
  motion_transfer: { en: "Motion transfer", zh: "动作迁移" },
  lipsync: { en: "Lip sync", zh: "口型同步" },
  upscale: { en: "Detailed upscaling", zh: "高精重绘" },
  upscale_fast: { en: "Fast upscaling", zh: "极速保真" },
};
const MIME = {
  image: ["image/jpeg", "image/png", "image/webp", "image/gif", "image/bmp"],
  video: ["video/mp4", "video/quicktime", "video/webm"],
  audio: ["audio/mpeg", "audio/wav", "audio/x-wav", "audio/mp4", "audio/x-m4a", "audio/ogg", "audio/flac", "audio/x-flac"],
};
const MB = { image: 20, video: 100, audio: 40 };

export const meta = {
  apiVersion: 1,
  key: "nikoapi-videos-h3",
  name: "nikoapi-videos-H3",
  version: "1.0.1",
  icon: "text:H3",
  author: { name: "NikoAPI" },
  website: "https://nikoapi.xyz",
  baseUrl: ORIGIN,
  description: {
    en: "MiniMax H3 video generation, keyframes, lip sync and upscaling",
    zh: "MiniMax H3 视频生成、首尾过渡、口型同步与超分辨率",
  },
  models: [MODEL],
  fetchMode: "per_task",
  protocols: ["openai_video"],
  usageSchema: {
    video_count: {
      type: "number",
      unit: "count",
      unitLabel: { en: "video", zh: "条" },
      description: { en: "Video generation unit price", zh: "视频生成单价" },
    },
    preset: { enum: Object.keys(PRESETS), enumLabels: PRESETS, description: { en: "Processing mode", zh: "处理模式" } },
  },
  usageExamples: Object.keys(PRESETS).map((preset) => ({ label: preset, facts: { video_count: 1, preset } })),
};

function integer(value, min, max, name) {
  if (typeof value === "string" && /^\d{1,4}$/.test(value)) value = Number(value);
  if (!Number.isInteger(value) || value < min || value > max) throw new Error(name + " must be an integer from " + min + " to " + max);
  return value;
}

function decodeRequest(ctx) {
  const body = ctx.body || {};
  const form = body.kind === "multipart";
  const input = form ? body.fields : body.value;
  if ((!form && body.kind !== "json") || !input || typeof input !== "object" || Array.isArray(input)) throw new Error("H3 requires JSON or multipart data");
  const fields = {};
  for (const key of Object.keys(input)) {
    if (!["model", "prompt", "preset", "seconds", "duration", "size", "width", "height", "sampler_steps", "interpolate"].includes(key))
      throw new Error("Unsupported H3 field. Send media as multipart input_reference files");
    if (form && (!Array.isArray(input[key]) || input[key].length !== 1)) throw new Error("Duplicate H3 field " + key);
    fields[key] = form ? input[key][0] : input[key];
  }
  const model = ctx.model || fields.model;
  if (!model || (fields.model !== undefined && fields.model !== model)) throw new Error("Conflicting H3 models");
  if (fields.seconds !== undefined && fields.duration !== undefined) throw new Error("Specify only one duration");
  const seconds = fields.seconds === undefined ? fields.duration : fields.seconds;
  const preset = fields.preset === undefined ? "reference" : fields.preset;
  if (typeof preset !== "string" || !Object.prototype.hasOwnProperty.call(PRESETS, preset)) throw new Error("Invalid H3 preset");
  const job = { preset };
  const upscale = preset === "upscale" || preset === "upscale_fast";
  const motion = preset === "motion_transfer";
  const lipsync = preset === "lipsync";
  const frames = preset === "tail_frame";
  const long = preset === "plus_30";
  const files = form ? body.files || [] : [];
  const counts = { image: 0, video: 0, audio: 0 };
  for (const file of files) {
    const kind = Object.keys(MIME).find((name) => MIME[name].includes(file.mimeType));
    if (file.field !== "input_reference" || !kind || !Number.isSafeInteger(file.size) || file.size < 1 || file.size > MB[kind] * 1048576)
      throw new Error("Invalid H3 input_reference file type or size");
    counts[kind]++;
  }
  if (counts.image > 9 || counts.video > 3 || counts.audio > 3) throw new Error("H3 accepts up to 9 images, 3 videos and 3 audio tracks");
  if (frames && (files.length < 1 || files.length > 2 || files.length !== counts.image)) throw new Error("Supply a last frame or a first and last frame");
  if (upscale && (files.length !== 1 || counts.video !== 1)) throw new Error("Upscaling requires one source video");
  if (motion && (files.length !== 2 || counts.image !== 1 || counts.video !== 1)) throw new Error("Motion transfer requires one image and one video");
  if (lipsync && (files.length !== 2 || counts.image !== 1 || counts.audio !== 1)) throw new Error("Lip sync requires one portrait and one audio track");

  if (!upscale && !motion) {
    if (typeof fields.prompt !== "string" || !fields.prompt.trim()) throw new Error("H3 requires a prompt");
    job.prompt = fields.prompt.trim();
  } else if (fields.prompt) throw new Error("This preset does not use a prompt");

  let { width, height } = fields;
  if (fields.size !== undefined) {
    const match = typeof fields.size === "string" && /^(\d{1,4})x(\d{1,4})$/.exec(fields.size);
    if (!match || width !== undefined || height !== undefined) throw new Error("Provide size as WIDTHxHEIGHT or use width and height");
    width = Number(match[1]);
    height = Number(match[2]);
  }
  if (upscale) {
    if (seconds !== undefined || (width !== undefined && fields.size === undefined)) throw new Error("Specify only the output short edge for upscaling");
    job.height = height === undefined ? 720 : integer(height, 480, 1080, "height");
  } else if (lipsync) {
    if (fields.size !== undefined) {
      if (!["1280x720", "720x1280", "1920x1080", "1080x1920"].includes(fields.size)) throw new Error("Invalid lip sync size");
      height = Math.max(width, height);
    } else if (width !== undefined) throw new Error("Lip sync follows the portrait aspect ratio");
    job.height = height === undefined ? 1280 : integer(height, 1280, 1920, "height");
    if (job.height !== 1280 && job.height !== 1920) throw new Error("Lip sync requires height 1280 or 1920");
  } else if (motion) {
    if (width !== undefined || height !== undefined) throw new Error("Motion transfer determines the output size");
  } else {
    const small = long || preset === "mood_film";
    if ((width === undefined) !== (height === undefined)) throw new Error("Specify both width and height");
    job.width = width === undefined ? (small ? 1184 : 1344) : integer(width, 32, 1440, "width");
    job.height = height === undefined ? (small ? 672 : 768) : integer(height, 32, 1440, "height");
  }
  if (!upscale) {
    const max = long ? 30 : frames ? 8 : lipsync ? (job.height === 1920 ? 30 : 60) : 15;
    job.seconds = seconds === undefined ? (long ? 30 : lipsync ? 10 : 8) : integer(seconds, long ? 16 : 2, max, "seconds");
  }
  if (fields.sampler_steps !== undefined || fields.interpolate !== undefined) {
    if (!frames) throw new Error("Only tail_frame supports sampling steps and interpolation");
    if (fields.sampler_steps !== undefined) {
      job.sampler_steps = integer(fields.sampler_steps, 8, 20, "sampler_steps");
      if (![8, 20].includes(job.sampler_steps)) throw new Error("Use 8 or 20 sampling steps");
    }
    if (fields.interpolate !== undefined) {
      if (form && ["true", "false"].includes(fields.interpolate)) fields.interpolate = fields.interpolate === "true";
      if (typeof fields.interpolate !== "boolean") throw new Error("interpolate must be boolean");
      job.interpolate = fields.interpolate;
    }
  }
  const action = frames && files.length === 2 ? "first_tail_to_video" : files.length ? "reference_to_video" : "text_to_video";
  return { kind: "submit", model, action, requestBody: { job } };
}

function authorization(ctx) {
  if (String(ctx.baseUrl || "").replace(/\/+$/, "") !== ORIGIN) throw new Error("Use the default H3 channel base URL");
  if (typeof ctx.apiKey !== "string" || !ctx.apiKey || /[^\x21-\x7e]/.test(ctx.apiKey)) throw new Error("Enter the H3 card code without a Bearer prefix");
  return { Authorization: "Bearer " + ctx.apiKey };
}

export function buildSubmitRequest(ctx) {
  const headers = authorization(ctx);
  if ((ctx.upstreamModel || ctx.model) !== MODEL || ctx.action === "remix") throw new Error("Invalid H3 channel model or action");
  const { job, nativeUpload } = ctx.requestBody;
  if (!ctx.files?.length || nativeUpload) {
    headers["Content-Type"] = "application/json";
    headers["Idempotency-Key"] = ctx.publicTaskId || utils.uuid();
    return { method: "POST", url: JOBS, headers, body: job };
  }
  // On an unmodified v1 host the compatible endpoint accepts repeated file
  // fields directly. Never drop an option only the native job API understands.
  if (job.preset === "motion_transfer" || job.sampler_steps !== undefined || job.interpolate !== undefined)
    throw new Error("This H3 option requires native media uploads on the gateway");
  const parts = [{ name: "model", value: job.preset }];
  if (job.prompt) parts.push({ name: "prompt", value: job.prompt });
  if (job.seconds) parts.push({ name: "seconds", value: String(job.seconds) });
  let size = job.width + "x" + job.height;
  if (job.preset === "lipsync") size = job.height === 1920 ? "1920x1080" : "1280x720";
  else if (!job.width) size = job.height + "x" + job.height;
  parts.push({ name: "size", value: size });
  for (const file of ctx.files) parts.push({ name: "input_reference", fileRef: file.ref });
  return { method: "POST", url: ORIGIN + "/v1/videos", headers, bodyType: "multipart", parts };
}

export function extractUsage(ctx) {
  return { video_count: 1, preset: ctx.requestBody.job.preset };
}

// H3 now uses opaque alphanumeric IDs. Older jobs have a numeric ID.
// Only the compatible endpoint adds the video_ prefix to the native ID.
function jobId(value) {
  if (Number.isSafeInteger(value) && value > 0) return String(value);
  if (typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value) && !/^0+$/.test(value)) return value;
  throw new Error("Invalid H3 task ID");
}

export function parseSubmitResponse(ctx, response) {
  const body = response.body || {};
  const id = body.job?.id ?? (typeof body.id === "string" && body.id.startsWith("video_") && body.id.slice(6));
  const job = { ...ctx.requestBody.job };
  delete job.prompt;
  return { taskId: jobId(id), taskData: { job } };
}

// Native reads still work after the card's final generation is consumed.
export function buildQueryRequest(ctx) {
  return { url: JOBS + "/" + jobId(ctx.taskId), method: "GET", headers: authorization(ctx) };
}

export function parseTaskResult(ctx, body) {
  const job = body?.job;
  if (!job || String(job.id) !== ctx.taskId) return { status: "UNKNOWN" };
  switch (job.status) {
    case "pending":
      return { status: "QUEUED" };
    case "running": {
      const progress = /(\d{1,3})(?:\.\d+)?\s*%/.exec(job.progress);
      if (progress && Number(progress[1]) > 0 && Number(progress[1]) < 100) return { status: "IN_PROGRESS", progress: progress[1] + "%" };
      return { status: "IN_PROGRESS" };
    }
    case "done":
      if (job.has_video !== true) return { status: "FAILURE", reason: "H3 未返回可下载的成片" };
      return { status: "SUCCESS", progress: "100%" };
    case "cancelled":
      return { status: "FAILURE", reason: "H3 视频任务已取消" };
    case "failed":
      return { status: "FAILURE", reason: "H3 视频生成失败，请检查素材和提示词" };
    default:
      return { status: "UNKNOWN" };
  }
}

export function listArtifacts(task) {
  return task.status === "SUCCESS" ? [{ key: "video", type: "video", mimeType: "video/mp4" }] : [];
}

export function buildContentRequest(ctx) {
  if (ctx.artifactKey !== "video") throw new Error("artifact_not_found");
  const url = JOBS + "/" + jobId(ctx.upstreamTaskId) + "/video?download=1";
  const headers = authorization(ctx);
  const method = ctx.clientRequest?.method === "HEAD" ? "HEAD" : "GET";
  const probe = utils.fetch({ url, method: "GET", headers: { ...headers, Range: "bytes=0-0" }, responseType: "bytes" });
  if ([301, 302, 303, 307, 308].includes(probe.status)) {
    const target = probe.headers.Location || probe.headers.location;
    if (typeof target !== "string" || !/^https:\/\/[a-z0-9.-]+(?::443)?\/[^\s#\\]*$/i.test(target)) throw new Error("Invalid H3 video location");
    return { url: target, method, credentialless: true };
  }
  return { url, method, headers };
}

export const protocols = {
  openai_video: {
    decodeRequest,
    render(_ctx, task) {
      const job = task.data?.job || {};
      const video = {};
      if (typeof job.preset === "string" && Object.prototype.hasOwnProperty.call(PRESETS, job.preset)) video.preset = job.preset;
      if (typeof job.seconds === "number" && job.seconds > 0 && job.seconds <= 60) video.seconds = job.seconds;
      if (Number.isInteger(job.width) && Number.isInteger(job.height)) video.size = job.width + "x" + job.height;
      if (task.status === "FAILURE") video.error = { code: "video_generation_failed", message: task.fail_reason || "H3 视频生成失败" };
      if (task.status === "SUCCESS" && task.finished_at > 0) video.expires_at = task.finished_at + 3 * 86400;
      return video;
    },
  },
};
