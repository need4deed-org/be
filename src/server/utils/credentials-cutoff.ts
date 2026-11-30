import User from "../../data/entity/user.entity";

export function isIssuedBeforeCutoff(
  { credentialsValidAfter }: Pick<User, "credentialsValidAfter">,
  iat: number | undefined,
): boolean {
  if (!credentialsValidAfter) {
    return false;
  }
  if (typeof iat !== "number") {
    return true;
  }
  return iat <= Math.floor(credentialsValidAfter.getTime() / 1000);
}

// a cut-off one second back: tokens compare by whole-second iat, and the ones issued right after must still pass
export function credentialsCutoffNow(): Date {
  return new Date(Date.now() - 1000);
}
