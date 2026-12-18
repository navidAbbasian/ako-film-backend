import { randomUUID } from 'crypto';
import { existsSync, mkdirSync } from 'fs';
import { extname, join } from 'path';
import { BadRequestException } from '@nestjs/common';
import { diskStorage } from 'multer';
import type { MulterOptions } from '@nestjs/platform-express/multer/interfaces/multer-options.interface';

/** Where uploaded ad videos and banner images are stored. */
export function adsUploadDir(env: NodeJS.ProcessEnv = process.env): string {
  const dir = env.ADS_UPLOAD_PATH || join(process.cwd(), 'data', 'ads');
  mkdirSync(dir, { recursive: true });
  return dir;
}

const ALLOWED = /\.(mp4|webm|mov|m4v|png|jpg|jpeg|webp|gif)$/i;
const MIME: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/mp4',
  '.webm': 'video/webm',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

export function mediaContentType(name: string): string {
  return MIME[extname(name).toLowerCase()] ?? 'application/octet-stream';
}

/** Multer options for POST /api/admin/ads/upload (multipart field "file"). */
export function adsUploadOptions(): MulterOptions {
  return {
    storage: diskStorage({
      destination: (_req, _file, cb) => {
        try {
          cb(null, adsUploadDir());
        } catch (err) {
          cb(err as Error, '');
        }
      },
      filename: (_req, file, cb) => {
        const ext = extname(file.originalname).toLowerCase();
        cb(null, `${randomUUID()}${ext}`);
      },
    }),
    limits: { fileSize: 400 * 1024 * 1024 }, // up to 400 MB (short ad videos)
    fileFilter: (_req, file, cb) => {
      const ok =
        ALLOWED.test(file.originalname) ||
        /^(video|image)\//.test(file.mimetype);
      cb(
        ok
          ? null
          : new BadRequestException(
              'Unsupported file type (mp4, webm, png, jpg, webp, gif)',
            ),
        ok,
      );
    },
  };
}

export function uploadFileExists(name: string): string | null {
  if (!/^[A-Za-z0-9._-]+$/.test(name)) return null;
  const p = join(adsUploadDir(), name);
  return existsSync(p) ? p : null;
}
