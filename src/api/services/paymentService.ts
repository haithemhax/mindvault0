export const PLAN_PRICES = {
  PRO: 9.99,
  ENTERPRISE: 29.99,
} as const;

export const PLAN_PRICES_DISPLAY = {
  PRO: '$9.99',
  ENTERPRISE: '$29.99',
} as const;

export const generatePaymentRef = (userId: string): string =>
  `MV-${userId.slice(0, 6).toUpperCase()}-${Date.now()}`;

/** Simulated card validation (dev / demo — use Stripe etc. in production) */
export const validateCard = (
  cardNumber: string,
  expiry: string,
  cvv: string,
  name: string
): { valid: boolean; error?: string } => {
  const digits = cardNumber.replace(/\s/g, '');
  if (digits.length < 15) return { valid: false, error: 'Invalid card number' };
  if (!expiry.match(/^\d{2}\/\d{2}$/)) return { valid: false, error: 'Invalid expiry date' };
  if (cvv.length < 3) return { valid: false, error: 'Invalid CVV' };
  if (!name.trim()) return { valid: false, error: 'Cardholder name required' };
  const [month, year] = expiry.split('/').map(Number);
  const now = new Date();
  const expDate = new Date(2000 + year, month - 1);
  if (expDate < new Date(now.getFullYear(), now.getMonth(), 1)) {
    return { valid: false, error: 'Card has expired' };
  }
  return { valid: true };
};

export const getCardType = (number: string): 'visa' | 'mastercard' | 'amex' | 'unknown' => {
  const n = number.replace(/\s/g, '');
  if (n.startsWith('4')) return 'visa';
  if (/^5[1-5]/.test(n) || /^2[2-7]/.test(n)) return 'mastercard';
  if (/^3[47]/.test(n)) return 'amex';
  return 'unknown';
};
