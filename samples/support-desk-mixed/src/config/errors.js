export const ERRORS = {
  MISSING_FIELDS: { status: 400, message: 'Some fields are missing' },
  UNKNOWN_STATUS: { status: 400, message: 'This status does not exist' },
  NOT_ALLOWED: { status: 403, message: 'You are not allowed to do this' },
  TICKET_NOT_FOUND: { status: 404, message: 'We could not find this ticket' },
  TICKET_CLOSED: { status: 409, message: 'This ticket is already closed' },
  SERVER_ERROR: { status: 500, message: 'Something broke on our side' },
};

export const BILLING_ERRORS = {
  UNKNOWN_PLAN: { status: 400, message: 'This plan does not exist' },
  CUSTOMER_NOT_FOUND: { status: 404, message: 'We could not find this customer' },
};
