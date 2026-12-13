import { BadRequestException } from '@nestjs/common';

/** The `code` the web app looks for to show its "we will let you know" notice instead of a plain error. */
export const AREA_NOT_COVERED = 'AREA_NOT_COVERED';

const MESSAGE =
  'There is no partner for this service in your area yet, so the order cannot be taken right now. We have kept your request and will cover your area and let you know very soon.';

/**
 * No partner covers the order's area for its service. Still a 400 (as before), so older apps keep showing the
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
