/** The product's name and the vendor credit printed on receipts. Change them here only. */
export const APP_NAME = 'Medical Store POS';

export const VENDOR_CREDIT = {
  name: 'Aceva Technology (PVT) LTD',
  phone: '+92 305 5552230',
} as const;

/** The credit as the last lines of a shared or printed text receipt. */
export const VENDOR_CREDIT_TEXT = `${VENDOR_CREDIT.name}\nContact: ${VENDOR_CREDIT.phone}`;
