import { BadRequestException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { mkdirSync } from 'fs';
import { diskStorage, memoryStorage, Options } from 'multer';
import { extname } from 'path';

/**
 * How a file is taken in, in one place.
 *
 * Five of the nine upload routes repeated the same 18-line block: a `diskStorage` that makes the folder,
 * a `filename` that is a random UUID plus the original extension, a size limit and an extension filter.
 * Only the folder and the refusal wording differed. Copied like that, one route could quietly end up
 * with a different size limit, or — worse — keep the client's own filename, which is how an upload
 * overwrites another one.
 */

export const IMAGE_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.webp'];
export const IMAGE_MAX_BYTES = 5 * 1024 * 1024;
export const ONLY_IMAGES_MESSAGE = 'Only JPG, PNG or WEBP images are allowed';

const lowerExtension = (originalname: string) =>
  extname(originalname).toLowerCase();

/**
 * Saved straight to disk under a random name: nobody can guess the name or overwrite another upload.
 *
 * @param directory  absolute path; created on first use
 * @param extensions allowed extensions, lower-case and with the dot
 * @param message    what the caller is told when the file is refused
 * @param maxBytes   size limit
 * @param accept     an extra check on the file, when the extension alone is not enough (audio, video)
 */
export function diskUpload(options: {
  directory: string;
  extensions?: string[];
  message?: string;
  maxBytes?: number;
  accept?: (file: { originalname: string; mimetype: string }) => boolean;
}): Options {
  const {
    directory,
    extensions = IMAGE_EXTENSIONS,
    message = ONLY_IMAGES_MESSAGE,
    maxBytes = IMAGE_MAX_BYTES,
    accept,
  } = options;

  return {
    limits: { fileSize: maxBytes },
    storage: diskStorage({
      destination: (_req, _file, done) => {
        mkdirSync(directory, { recursive: true });
        done(null, directory);
      },
      filename: (_req, file, done) =>
        done(null, `${randomUUID()}${lowerExtension(file.originalname)}`),
    }),
    fileFilter: (_req, file, done) => {
      const isAllowed =
        extensions.includes(lowerExtension(file.originalname)) &&
        (!accept || accept(file));
      // multer's callback is two overloads, not one call with both arguments.
      if (isAllowed) done(null, true);
      else done(new BadRequestException(message));
    },
  };
}

/**
 * Held in memory so the route can check the actual bytes before writing anything (a renamed `.exe` does
 * not become a photo by being called `.jpg`). The route writes the file itself.
 */
export function memoryUpload(options: {
  maxBytes: number;
  message: string;
  accept: (file: { originalname: string; mimetype: string }) => boolean;
}): Options {
  return {
    limits: { fileSize: options.maxBytes },
    storage: memoryStorage(),
    fileFilter: (_req, file, done) => {
      if (options.accept(file)) done(null, true);
      else done(new BadRequestException(options.message));
    },
  };
}
