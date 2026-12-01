"use strict";
/* Utilitário de miniaturas no servidor.
 * - Para vídeos: tenta extrair um fotograma real em JPEG usando ffmpeg (se disponível no sistema).
 * - Se ffmpeg não estiver instalado, gera uma miniatura SVG leve estática como poster de fallback.
 * - Para imagens: mantém o ficheiro otimizado enviado pelo cliente (e opcionalmente cria versão reduzida via ffmpeg se disponível).
 */
const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");

function runExec(bin, args, timeoutMs = 6000) {
  return new Promise((resolve) => {
    execFile(bin, args, { timeout: timeoutMs }, (err) => resolve(!err));
  });
}

function buildSvgPoster() {
  return Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 640">' +
      '<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">' +
      '<stop offset="0%" stop-color="#191919"/><stop offset="100%" stop-color="#2c241d"/>' +
      "</linearGradient></defs>" +
      '<rect width="360" height="640" fill="url(#g)"/>' +
      '<circle cx="180" cy="320" r="44" fill="rgba(255,255,255,0.14)" stroke="rgba(255,255,255,0.35)" stroke-width="2"/>' +
      '<polygon points="168,298 168,342 204,320" fill="#ffffff"/>' +
    "</svg>",
    "utf8"
  );
}

async function generateMediaThumbnail({ kind, filePath, dir, baseName }) {
  if (kind === "video") {
    const jpgName = `${baseName}-thumb.jpg`;
    const jpgPath = path.join(dir, jpgName);
    const ok = await runExec("ffmpeg", [
      "-y", "-ss", "00:00:00.5", "-i", filePath,
      "-vframes", "1", "-vf", "scale=480:-2", "-q:v", "5", jpgPath
    ]);
    if (ok && fs.existsSync(jpgPath) && fs.statSync(jpgPath).size > 200) {
      return { fileName: jpgName, filePath: jpgPath, mime: "image/jpeg", buf: fs.readFileSync(jpgPath) };
    }
    const svgName = `${baseName}-thumb.svg`;
    const svgPath = path.join(dir, svgName);
    const svgBuf = buildSvgPoster();
    fs.writeFileSync(svgPath, svgBuf);
    return { fileName: svgName, filePath: svgPath, mime: "image/svg+xml", buf: svgBuf };
  }

  // Para imagens: tenta criar uma miniatura JPEG 360px se ffmpeg existir no servidor
  const thumbName = `${baseName}-thumb.jpg`;
  const thumbPath = path.join(dir, thumbName);
  const ok = await runExec("ffmpeg", [
    "-y", "-i", filePath, "-vf", "scale='min(360,iw)':-2", "-q:v", "6", thumbPath
  ]);
  if (ok && fs.existsSync(thumbPath) && fs.statSync(thumbPath).size > 200) {
    return { fileName: thumbName, filePath: thumbPath, mime: "image/jpeg", buf: fs.readFileSync(thumbPath) };
  }
  return null;
}

async function generateVideoPoster(videoPath, outPath) {
  const ok = await runExec("ffmpeg", [
    "-y", "-ss", "00:00:00.5", "-i", videoPath,
    "-vframes", "1", "-vf", "scale=480:-2", "-q:v", "5", outPath
  ]);
  return Boolean(ok && fs.existsSync(outPath) && fs.statSync(outPath).size > 200);
}

module.exports = { generateMediaThumbnail, generateVideoPoster };
