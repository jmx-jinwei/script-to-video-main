/**
 * Web conversion job manager — async tasks with disk persistence.
 */

const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');
const { convertPptx, convertImages, exportVideo } = require('./converter');

const JOBS = new Map();

function getWorkspaceRoot() {
  // 打包成桌面应用后，安装目录只读，数据目录由 Electron 通过
  // S2V_WORKSPACE 指向 %APPDATA%/<app>/workspace；开发模式仍用仓库内目录。
  return process.env.S2V_WORKSPACE
    ? path.resolve(process.env.S2V_WORKSPACE)
    : path.join(__dirname, '..', 'web-workspace');
}

function jobMetaPath(jobDir) {
  return path.join(jobDir, 'job.json');
}

function persistJob(job) {
  const meta = {
    id: job.id,
    status: job.status,
    progress: job.progress,
    message: job.message,
    error: job.error,
    videoName: job.videoName,
    videoPath: job.videoPath,
    exportPath: job.exportPath,
    sizeBytes: job.sizeBytes,
    sizeMB: job.sizeMB,
    projectDir: job.dir,
    inputType: job.inputType,
    projectName: job.projectName || null,
    mode: job.mode || 'edit',
    // 交互式编辑态：scripts（逐页台词）、options（音色/转场等）— 见 web-projects.js
    edit: job.edit || null,
    createdAt: job.createdAt,
    finishedAt: job.finishedAt || null,
  };
  fs.writeFileSync(jobMetaPath(job.dir), JSON.stringify(meta, null, 2), 'utf-8');
}

function loadJobsFromDisk() {
  const jobsRoot = path.join(getWorkspaceRoot(), 'jobs');
  if (!fs.existsSync(jobsRoot)) return;

  for (const id of fs.readdirSync(jobsRoot)) {
    const dir = path.join(jobsRoot, id);
    const metaFile = jobMetaPath(dir);
    if (!fs.existsSync(metaFile)) continue;

    try {
      const meta = JSON.parse(fs.readFileSync(metaFile, 'utf-8'));
      // Do not retain credentials from older job files when restoring history.
      delete meta.autoApiKey;
      // 服务重启后，进行中的后台任务已随进程消失，标记为失败避免永远卡住
      if (meta.status === 'preparing' || meta.status === 'generating' || meta.status === 'running' || meta.status === 'pending') {
        meta.status = 'error';
        meta.message = '服务重启导致任务中断，请重新操作';
        meta.error = meta.error || '服务重启，任务中断';
      }
      JOBS.set(id, { ...meta, dir });
    } catch { /* skip corrupt */ }
  }
}

function createJob(meta) {
  const id = randomUUID().slice(0, 8);
  const jobDir = path.join(getWorkspaceRoot(), 'jobs', id);
  fs.mkdirSync(jobDir, { recursive: true });

  const job = {
    id,
    dir: jobDir,
    status: 'pending',
    progress: 0,
    message: '等待开始…',
    error: null,
    videoPath: null,
    exportPath: null,
    videoName: null,
    sizeBytes: null,
    sizeMB: null,
    projectName: null,
    edit: null,
    createdAt: Date.now(),
    finishedAt: null,
    ...meta,
  };

  JOBS.set(id, job);
  persistJob(job);
  return job;
}

function getJob(id) {
  return JOBS.get(id) || null;
}

function updateJob(id, patch) {
  const job = JOBS.get(id);
  if (!job) return null;
  Object.assign(job, patch);
  persistJob(job);
  return job;
}

/**
 * Run conversion using the unified converter backend.
 */
async function runJob(job, files, options) {
  updateJob(job.id, { status: 'running', progress: 5, message: '准备文件…' });

  const onProgress = ({ progress, message }) => {
    updateJob(job.id, { progress, message });
  };

  try {
    const commonOpts = {
      apiKey: options.apiKey,
      provider: options.provider,
      model: options.model || undefined,
      voice: options.voice,
      music: options.music,
      musicVolume: options.musicVolume,
      transition: options.transition,
      resolution: options.resolution,
      style: options.style,
      projectName: options.projectName,
      outputDir: job.dir,
      onProgress,
    };

    let result;

    if (options.inputType === 'ppt') {
      const pptxPath = files.pptx;
      if (!pptxPath || !fs.existsSync(pptxPath)) {
        throw new Error('未找到上传的 PPT 文件');
      }
      result = await convertPptx(pptxPath, commonOpts);
    } else {
      const imagesDir = files.imagesDir;
      if (!imagesDir || !fs.existsSync(imagesDir)) {
        throw new Error('未找到上传的图片');
      }
      result = await convertImages(imagesDir, commonOpts);
    }

    updateJob(job.id, { progress: 92, message: '保存视频文件…' });

    const exported = exportVideo(result.videoPath, job.id, result.videoName);

    updateJob(job.id, {
      status: 'done',
      progress: 100,
      message: '转换完成，可预览或下载保存',
      videoPath: result.videoPath,
      exportPath: exported.exportPath,
      videoName: result.videoName,
      sizeBytes: exported.sizeBytes,
      sizeMB: exported.sizeMB,
      finishedAt: Date.now(),
    });
  } catch (err) {
    updateJob(job.id, {
      status: 'error',
      progress: 0,
      message: '转换失败',
      error: err.message,
      finishedAt: Date.now(),
    });
  }
}

function jobToJson(job) {
  if (!job) return null;
  return {
    id: job.id,
    status: job.status,
    progress: job.progress,
    message: job.message,
    error: job.error,
    inputType: job.inputType || null,
    projectName: job.projectName || null,
    mode: job.mode || 'edit',
    edit: job.edit || null,
    videoUrl: job.status === 'done' ? `/api/jobs/${job.id}/video` : null,
    downloadUrl: job.status === 'done' ? `/api/jobs/${job.id}/download` : null,
    videoName: job.videoName,
    sizeBytes: job.sizeBytes,
    sizeMB: job.sizeMB,
    exportPath: job.exportPath || null,
    projectDir: job.dir,
    createdAt: job.createdAt,
    finishedAt: job.finishedAt,
  };
}

// Restore jobs on module load
loadJobsFromDisk();

function listRecentJobs(limit = 10) {
  const jobsRoot = path.join(getWorkspaceRoot(), 'jobs');
  if (!fs.existsSync(jobsRoot)) return [];

  return fs.readdirSync(jobsRoot)
    .map(id => getJob(id))
    .filter(Boolean)
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
    .slice(0, limit)
    .map(jobToJson);
}

module.exports = {
  createJob,
  getJob,
  updateJob,
  runJob,
  jobToJson,
  getWorkspaceRoot,
  listRecentJobs,
};
