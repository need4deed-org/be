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
  issuedAtMs?: number,
): boolean {
  if (isIssuedBeforeCutoff(user, iat)) {
    return true;
  }
  const cutoff = user.sessionsValidAfter;
  if (!cutoff) {
    return false;
  }
  if (typeof issuedAtMs === "number") {
    return issuedAtMs <= cutoff.getTime();
  }
  // tokens from before the ms claim: only an earlier second is surely before the cut-off
  return typeof iat !== "number" || iat < Math.floor(cutoff.getTime() / 1000);
}
