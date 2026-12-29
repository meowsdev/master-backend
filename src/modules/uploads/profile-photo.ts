import { join } from 'path';

/**
 * Where a profile picture is kept. Its own file, beside chat-image.ts and the rest, because the partner's
 * verification reads it too (the KYC "your photo" can be filled from the picture already on the account), and a
 * service must not have to import a controller to know where a folder is.
 */
export const PROFILE_PHOTO_DIR = join(
  process.cwd(),
  'uploads',
  'profile-photos',
);
