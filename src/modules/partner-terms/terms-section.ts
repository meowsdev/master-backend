/** One part of the partner terms: a heading and its points. The text itself is written by an admin and lives in
 * the database (PartnerTermsVersion); nothing is built into the code (owner, 2026-12-17). */
export interface TermsSection {
  heading: string;
  points: string[];
}
