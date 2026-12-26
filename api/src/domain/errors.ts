/** An error the caller can act on. Anything else becomes a plain 500. */
export class AppError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

/** Also used when a supplier asks for something that is not theirs, so the two cannot be told apart. */
export const notFound = (what = 'Record') => new AppError(404, 'not_found', `${what} not found`);
export const conflict = (code: string, message: string) => new AppError(409, code, message);
export const invalid = (code: string, message: string) => new AppError(422, code, message);
export const forbidden = (message = 'Your role cannot do this') => new AppError(403, 'forbidden', message);
