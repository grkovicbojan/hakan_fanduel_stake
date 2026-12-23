export class UserError extends Error {}

// Validation errors become 400 with their message; anything else is a 500.
export const route = fn => async (req, res, next) => {
  try {
    await fn(req, res);
  } catch (e) {
    if (e instanceof UserError || e.userError) return res.status(400).json({ error: e.message });
    next(e);
  }
};
