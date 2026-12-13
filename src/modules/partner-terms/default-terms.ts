/**
 * Version 1 of the partner terms: the text used before an admin publishes their own. Plain-language terms written
 * for this app; have them checked by a lawyer before relying on them. Admin edits create later versions in the
 * database (PartnerTermsVersion); this one is never changed, so what early partners accepted stays provable.
 */
export interface TermsSection {
  heading: string;
  points: string[];
}

export const DEFAULT_TERMS_TITLE = 'Service Partner Terms and Responsibilities';

export const DEFAULT_TERMS_SECTIONS: TermsSection[] = [
  {
    heading: '1. Who you are and your relationship with us',
    points: [
      'You are joining this platform as an independent service partner. You are not an employee of the platform.',
      'Every detail you give for verification (name, NID, address, photo, emergency contact) is true and your own. Giving false details, or someone else’s, cancels the account at once.',
    ],
  },
  {
    heading: '2. Conduct: zero tolerance',
    points: [
      'Violence, threats, abusive language, harassment (including sexual harassment), theft, fraud or any dishonest behaviour towards a client, their family, platform staff or anyone else is completely forbidden.',
      'The platform takes no responsibility for such an incident. Your account will be closed permanently, and if needed your details will be handed to the police and law-enforcement agencies.',
      'Respect the client’s home, belongings and privacy. Do not touch or take anything outside the work itself.',
    ],
  },
  {
    heading: '3. Responsibility for the work',
    points: [
      'The quality and safety of every job you do, and any damage, accident or loss that happens during the work, are entirely your own responsibility. The platform is not liable for them.',
      'If your work causes the client any loss, you have to compensate it yourself.',
      'You are also responsible for the work and conduct of the specialists on your team.',
      'You yourself arrange the precautions and equipment needed for your safety and that of others.',
    ],
  },
  {
    heading: '4. Platform rules',
    points: [
      'Keep orders, payments and communication inside the platform. Do not take a client outside the platform to work with them.',
      'Pay the platform’s commission and your dues on time. While a due is unpaid, taking new work can be stopped.',
      'Use a client’s phone number, address and personal details only for the work, and share them with no one.',
    ],
  },
  {
    heading: '5. Your details and contact',
    points: [
      'If you cannot be reached, or an incident happens, the platform may contact the emergency number you gave.',
      'Where the law requires it, your verification details may be given to law-enforcement agencies.',
    ],
  },
  {
    heading: '6. Changes and cancellation',
    points: [
      'If you break the rules, the platform may suspend or permanently close your account without notice.',
      'The platform may change these terms from time to time; if it does, you may be asked to accept them again.',
    ],
  },
];
