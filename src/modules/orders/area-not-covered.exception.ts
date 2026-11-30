import { BadRequestException } from '@nestjs/common';

/** The `code` the web app looks for to show its "we will let you know" notice instead of a plain error. */
export const AREA_NOT_COVERED = 'AREA_NOT_COVERED';

const MESSAGE =
  'আপনার এলাকায় এখনো এই সার্ভিসের কোনো প্রোভাইডার নেই, তাই অর্ডারটি এখন নেওয়া যাচ্ছে না। আপনার request আমরা রেখে দিয়েছি, খুব তাড়াতাড়ি আপনার এলাকা কভার করে আপনাকে জানাব।';

/**
 * No provider covers the order's area for its service. Still a 400 (as before), so older apps keep showing the
 * message; newer ones read `code` and show a notice. `requestId` is the saved request, when it could be saved.
 */
export class AreaNotCoveredException extends BadRequestException {
  constructor(readonly requestId: string | null = null) {
    super({
      statusCode: 400,
      error: 'Bad Request',
      code: AREA_NOT_COVERED,
      message: MESSAGE,
      requestId,
    });
  }
}
