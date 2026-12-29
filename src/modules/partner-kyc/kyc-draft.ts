import { Prisma } from '@prisma/client';
import { SaveKycDraftDto } from './dto/partner-kyc.dto';

/*
 * A half-filled verification form, kept so the applicant can stop after one step and carry on later from the same
 * place (owner, 2026-12-17). Nothing is checked here: a draft is allowed to be wrong or incomplete, and every rule
 * (valid NID, real district, three different pictures, two family numbers) is applied when it is SENT, by
 * `checkedForm`. A draft is simply a PartnerKyc row whose `submittedAt` is still null, which is what already keeps
 * it out of the office's review list.
 *
 * Two homes, as when the form is sent: the identity fields belong to the PartnerKyc row, the digital partner's own
 * words (bio, years, links, CV) to the PartnerProfile.
 */

/** Only the keys the draft actually carries: an absent key leaves what was saved before untouched. */
const put = <T>(
  target: Record<string, unknown>,
  key: string,
  value: T | undefined,
) => {
  if (value !== undefined) target[key] = value;
};

/** What goes on the PartnerKyc row. */
export function draftKycFields(
  dto: SaveKycDraftDto,
): Prisma.PartnerKycUncheckedUpdateInput {
  const data: Record<string, unknown> = {};
  put(data, 'fullName', dto.fullName?.trim());
  put(data, 'fatherName', dto.fatherName?.trim());
  put(data, 'motherName', dto.motherName?.trim());
  put(data, 'gender', dto.gender || undefined);
  put(data, 'districtId', dto.districtId);
  put(data, 'upazilaId', dto.upazilaId);
  put(data, 'postCode', dto.postCode?.trim());
  put(data, 'addressDetail', dto.addressDetail?.trim());
  put(data, 'nidNumber', dto.nidNumber?.replace(/\s/g, ''));
  put(data, 'tradeLicenseNo', dto.tradeLicenseNo?.trim());
  put(data, 'organizationName', dto.organizationName?.trim());
  put(data, 'nidFrontUrl', dto.nidFrontKey);
  put(data, 'nidBackUrl', dto.nidBackKey);
  put(data, 'selfieUrl', dto.selfieKey);
  if (dto.emergencyContacts) data.emergencyContacts = dto.emergencyContacts;
  return data;
}

/** What goes on the PartnerProfile (a digital partner's own words). */
export function draftPartnerFields(
  dto: SaveKycDraftDto,
): Prisma.PartnerProfileUncheckedUpdateInput {
  const data: Record<string, unknown> = {};
  put(data, 'bio', dto.bio?.trim());
  put(data, 'experienceYears', dto.experienceYears);
  put(data, 'cvLink', dto.cvLink?.trim());
  put(data, 'cvFileKey', dto.cvFileKey);
  if (dto.portfolioLinks)
    data.portfolioLinks = dto.portfolioLinks
      .map((link) => link.trim())
      .filter(Boolean);
  return data;
}
