import * as path from "path";

const publicFixturesFromHere = ["..", "..", "public", "data"];

export const TRUTHY = new Set([
  "1",
  "YES",
  "Yes",
  "yes",
  "TRUE",
  "True",
  "true",
]);

export const CDNBaseUrl =
  process.env.CDN_BASE_URL || "https://cdn.need4deed.org";

export const selfUrl = process.env.SELF_URL || "http://vmpub:5000";

export const seedPLZFile = path.join(
  __dirname,
  ...publicFixturesFromHere,
  "PLZs.json",
);
export const seedAllPLZFile = path.join(
  __dirname,
  ...publicFixturesFromHere,
  "plzs-all-de.json",
);
export const seedDistrictFile = path.join(
  __dirname,
  ...publicFixturesFromHere,
  "districts-berlin.json",
);

export const seedLanguageFile = path.join(
  __dirname,
  ...publicFixturesFromHere,
  "languages.json",
);

export const seedLanguageInUseFile = path.join(
  __dirname,
  ...publicFixturesFromHere,
  "languages_in_use.json",
);

export const seedCategoryFile = path.join(
  __dirname,
  ...publicFixturesFromHere,
  "categories.json",
);

export const seedActivityFile = path.join(
  __dirname,
  ...publicFixturesFromHere,
  "activities.json",
);

export const seedSkillFile = path.join(
  __dirname,
  ...publicFixturesFromHere,
  "skills.json",
);

export const seedLeadFromFile = path.join(
  __dirname,
  ...publicFixturesFromHere,
  "leads.json",
);

export const seedAgentsFile = path.join(
  __dirname,
  ...["..", "data", "seeds", "fixtures"],
  "nid-agents.json",
);

export const seedOpportunitiesFile = path.join(
  __dirname,
  ...["..", "data", "seeds", "fixtures"],
  "nid-opportunities.json",
);

export const seedVolunteersFile = path.join(
  __dirname,
  ...["..", "data", "seeds", "fixtures"],
  "nid-volunteers.json",
);

export const seedEventsFile = path.join(
  __dirname,
  ...["..", "data", "seeds", "fixtures"],
  "nid-events.json",
);

export const urlApp = process.env.URL_APP || "https://need4deed.org";

export const urlEmailVerification =
  process.env.URL_EMAIL_VERIFICATION || `${urlApp}/verify-email`;

export const urlPasswordReset =
  process.env.URL_PASSWORD_RESET || `${urlApp}/reset-password`;

export const urlCoordinatorInvite =
  process.env.URL_COORDINATOR_INVITE || `${urlApp}/register-with-invite`;

export const urlNgoRegistration =
  process.env.URL_NGO_REGISTRATION || `${urlApp}/register/volunteer`;

export const emailVerificationManifestUrl =
  CDNBaseUrl + "/emails/verification.json";

export const emailPasswordResetManifestUrl =
  CDNBaseUrl + "/emails/password-reset.json";

export const emailSuggestionManifestUrl =
  CDNBaseUrl + "/emails/suggestion.json";
export const emailSuggestionAccompanyingManifestUrl =
  CDNBaseUrl + "/emails/suggestionaccompanying.json";
export const emailRegistrationManifestUrl =
  CDNBaseUrl + "/emails/registration.json";
export const emailAccompanyMatchVolunteerManifestUrl =
  CDNBaseUrl + "/emails/accompanymatchvolunteer.json";
export const emailStaleManifestUrl = CDNBaseUrl + "/emails/stale.json";
export const emailIntroductionManifestUrl =
  CDNBaseUrl + "/emails/introduction.json";
export const emailPostMatchCheckupManifestUrl =
  CDNBaseUrl + "/emails/checkup.json";
export const emailAccompanyNotFoundManifestUrl =
  CDNBaseUrl + "/emails/accompanynotfound.json";
export const emailAccompanyMatchManifestUrl =
  CDNBaseUrl + "/emails/accompanymatch.json";
export const emailRegularUpdateManifestUrl = CDNBaseUrl + "/emails/update.json";
export const emailNewRegularManifestUrl =
  CDNBaseUrl + "/emails/confirmation.json";
export const emailNewAccompanyingManifestUrl =
  CDNBaseUrl + "/emails/confirmationaccompanying.json";

export const emailTaggedManifestUrl = CDNBaseUrl + "/emails/tagged.json";
export const emailCommunicationReminderManifestUrl =
  CDNBaseUrl + "/emails/communication-reminder.json";
export const emailAgentAccessManifestUrl =
  CDNBaseUrl + "/emails/agent-access.json";
export const emailSuggestionRequestManifestUrl =
  CDNBaseUrl + "/emails/suggestion-request.json";
export const emailCgcApplicationManifestUrl =
  CDNBaseUrl + "/emails/cgcapplication.json";
export const cgcApplicationResendGuardMs = 60 * 1000;
export const cgcApplicationFormFileName = "EFZ_Antrag_V.pdf";
export const cgcApplicationFormUrl =
  CDNBaseUrl + "/emails/" + cgcApplicationFormFileName;

export const emailFromVolunteer =
  process.env.EMAIL_FROM_VOLUNTEER || "volunteer@need4deed.org";
export const emailFromContact =
  process.env.EMAIL_FROM_CONTACT || "contact@need4deed.org";
export const emailFromAccompanying =
  process.env.EMAIL_FROM_ACCOMPANYING || "accompanying@need4deed.org";
export const emailFromCommunity =
  process.env.EMAIL_FROM_COMMUNITY || "community@need4deed.org";
export const emailFromNotify =
  process.env.EMAIL_FROM_NOTIFY || "coordinators@need4deed.org";

export const errorEmailRecipient =
  process.env.ERROR_EMAIL || "dev@need4deed.org";

export const emailTemplateTtlMs =
  Number(process.env.EMAIL_TEMPLATE_TTL_MS) || 10 * 60 * 1000;

export const emailTemplateRetryMs = 60 * 1000;

export const cdnStorageConfig = {
  endpoint: process.env.CDN_S3_ENDPOINT || "https://s3.pub2.infomaniak.cloud",
  region: process.env.CDN_S3_REGION || "us-east-1",
  bucket: process.env.CDN_S3_BUCKET || "",
  accessKeyId: process.env.CDN_S3_ACCESS_KEY_ID || "",
  secretAccessKey: process.env.CDN_S3_SECRET_ACCESS_KEY || "",
};
export const cdnCacheSeconds = 5 * 60;
export const cdnFetchTimeoutMs = 5000;
export const emailTemplateFetchTimeoutMs =
  Number(process.env.EMAIL_TEMPLATE_FETCH_TIMEOUT_MS) || 5000;

export const REFRESH_LIFESPAN_MS = 7 * 24 * 60 * 60 * 1000;
export const REFRESH_GRACE_MS = 24 * 60 * 60 * 1000;
export const ACCESS_LIFESPAN_MS = 15 * 60 * 1000;
export const VERIFY_LIFESPAN_MS = 24 * 60 * 60 * 1000;
export const RESET_LIFESPAN_MS = 60 * 60 * 1000;
export const COORDINATOR_INVITE_LIFESPAN_MS = 7 * 24 * 60 * 60 * 1000;
export const NGO_REGISTRATION_LIFESPAN_MS = 90 * 24 * 60 * 60 * 1000;
export const pluginTimeout = 300 * 1000;

export const accessCookieName = "access";
export const refreshCookieName = "refresh";

export const apiKeyHeaderName = "x-api-key";
export const cookieOptions = {
  signed: TRUTHY.has(process.env.SIGN_COOKIES || ""),
  httpOnly: true,
  secure: (process.env.NODE_ENV || "development") === "production",
  sameSite: ((process.env.NODE_ENV || "development") === "production"
    ? "none"
    : "lax") as boolean | "none" | "lax" | "strict",
  path: "/",
};

export const defaultFrom = process.env.EMAIL_FROM || "";

export const isDev = process.env.NODE_ENV === "development";
export const isTest = process.env.NODE_ENV === "test";
export const isProd = process.env.NODE_ENV === "production";
export const shouldTruncateAll = TRUTHY.has(process.env.TRUNCATE_ALL || "");
export const shouldRunMigrations = TRUTHY.has(process.env.RUN_MIGRATIONS || "");
export const nidsToken = process.env.NIDS_TOKEN || "";

export const authAccessTokenCookieName = "access";
export const authRefreshTokenCookieName = "refresh";

export const defaultPageSize = 12;

export const titleOrphanageAgent = "Orphanage For Opportunities";

export const berlinTimeZone = "Europe/Berlin";

export const berlinDateTimeFormat = new Intl.DateTimeFormat("sv-SE", {
  timeZone: berlinTimeZone,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});
