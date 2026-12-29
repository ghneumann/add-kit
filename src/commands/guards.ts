export interface CommentAuthor {
  login: string;
  type?: string | null;
}

export function isBotAuthor(author: CommentAuthor): boolean {
  if (author.type === "Bot") {
    return true;
  }
  return author.login.toLowerCase().endsWith("[bot]");
}

/**
 * Fail-closed actor allowlist check.
 * Returns false if login is empty or not explicitly listed (case-insensitive exact match).
 */
export function isAllowedActor(login: string, allowedActors: readonly string[]): boolean {
  const normalized = login.trim().toLowerCase();
  if (normalized.length === 0) {
    return false;
  }
  return allowedActors.some((actor) => actor.trim().toLowerCase() === normalized);
}
