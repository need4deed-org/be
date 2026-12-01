import User from "../../data/entity/user.entity";

function isIssuedBefore(cutoff: Date | null, iat: number | undefined): boolean {
  if (!cutoff) {
    return false;
  }
  if (typeof iat !== "number") {
    return true;
  }
  return iat <= Math.floor(cutoff.getTime() / 1000);
}

export function isIssuedBeforeCutoff(
  { credentialsValidAfter }: Pick<User, "credentialsValidAfter">,
  iat: number | undefined,
): boolean {
  return isIssuedBefore(credentialsValidAfter, iat);
}

// sessions also end on a password change or reset; email links (verify, reset) only on deactivation
export function isSessionIssuedBeforeCutoff(
  user: Pick<User, "credentialsValidAfter" | "sessionsValidAfter">,
  iat: number | undefined,
): boolean {
  return (
    isIssuedBeforeCutoff(user, iat) ||
    isIssuedBefore(user.sessionsValidAfter, iat)
  );
}

// one second back: tokens carry whole-second iat, and the ones issued right after must still pass
export function cutoffNow(): Date {
  return new Date(Date.now() - 1000);
}
