// An error whose message is meant for the person using the app, with the HTTP status to answer with.
export class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
