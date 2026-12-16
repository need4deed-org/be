import { OpportunityVolunteerStatusType } from "need4deed-sdk";
import { MigrationInterface, QueryRunner } from "typeorm";
import { isProd } from "../../config/constants";
import {
  applyDatedMatchChanges,
  DatedMatchChange,
} from "../utils/legacy-match-changes";

const { ACTIVE, MATCHED, PAST, PENDING } = OpportunityVolunteerStatusType;

const DECEMBER_MATCH_CHANGES: DatedMatchChange[] = [
  [506, 427, PENDING, PAST, "2025-08-12", "2025-08-14"],
  [83, 85, PENDING, PAST, null, "2024-07-01"],
  [83, 222, PENDING, MATCHED, "2025-01-23", null],
  [83, 112, PENDING, PAST, null, "2024-08-22"],
  [365, 460, PENDING, PAST, null, "2025-09-04"],
  [365, 282, MATCHED, PAST, null, "2025-03-19"],
  [449, 14, PENDING, PAST, "2025-06-25", "2025-12-09"],
  [185, 14, PENDING, PAST, "2024-08-08", "2024-11-05"],
  [700, 656, PAST, PAST, null, "2026-07-28"],
  [750, 682, MATCHED, PAST, null, "2026-07-16"],
  [269, 14, MATCHED, PAST, "2024-10-18", "2024-12-31"],
  [691, 14, MATCHED, PAST, null, "2026-03-24"],
  [172, 240, PENDING, PAST, null, "2025-02-10"],
  [201, 101, PENDING, PAST, null, "2024-08-01"],
  [59, 25, PAST, PAST, null, "2024-12-15"],
  [243, 99, PENDING, PAST, "2024-09-10", "2025-01-01"],
  [102, 492, MATCHED, PAST, "2025-10-21", "2025-11-10"],
  [82, 50, PENDING, PAST, "2024-06-05", "2025-01-01"],
  [82, 73, PENDING, PAST, "2024-07-02", "2024-07-20"],
  [40, 50, PENDING, MATCHED, "2024-05-08", null],
  [70, 427, PENDING, MATCHED, "2025-08-01", null],
  [81, 50, PENDING, MATCHED, "2024-05-10", null],
  [337, 204, PENDING, PAST, "2025-01-16", "2025-03-31"],
  [355, 52, PENDING, PAST, "2025-01-28", "2025-03-21"],
  [944, 1001, MATCHED, PAST, null, "2026-09-29"],
  [14, 50, PENDING, MATCHED, "2024-05-08", null],
  [105, 50, PENDING, MATCHED, "2024-05-08", null],
  [512, 589, MATCHED, PAST, "2026-03-04", "2026-09-01"],
  [711, 589, MATCHED, PAST, null, "2026-04-01"],
  [121, 67, PENDING, PAST, "2024-06-03", "2024-11-18"],
  [145, 102, PENDING, PAST, "2024-07-08", "2025-01-01"],
  [298, 142, PENDING, PAST, "2024-11-19", "2025-01-31"],
  [476, 389, PENDING, PAST, null, "2025-07-15"],
  [626, 222, null, PAST, null, "2025-11-25"],
  [786, 594, MATCHED, PAST, null, "2026-08-22"],
  [511, 224, MATCHED, PAST, null, "2025-12-31"],
  [779, 788, MATCHED, PAST, null, "2026-05-05"],
  [233, 664, PENDING, MATCHED, "2026-02-10", null],
  [935, 360, null, MATCHED, "2026-09-18", null],
  [201, 104, PENDING, PAST, null, "2025-08-01"],
  [748, 731, PENDING, MATCHED, "2026-03-26", null],
  [246, 175, null, MATCHED, "2025-05-27", null],
  [499, 427, PENDING, PAST, null, "2025-08-22"],
  [791, 652, ACTIVE, ACTIVE, null, "2026-06-09"],
  [35, 12, PENDING, MATCHED, "2024-03-22", null],
  [38, 12, PENDING, MATCHED, "2024-03-26", null],
  [280, 12, PENDING, MATCHED, "2024-11-12", null],
  [314, 12, PENDING, MATCHED, "2024-12-02", null],
  [107, 55, PENDING, MATCHED, "2024-05-31", null],
  [308, 124, ACTIVE, ACTIVE, null, "2025-01-13"],
  [308, 55, PENDING, MATCHED, "2024-12-04", null],
  [380, 296, null, MATCHED, "2025-03-18", null],
  [655, 579, MATCHED, PAST, null, "2026-05-19"],
  [249, 124, ACTIVE, ACTIVE, null, "2024-10-26"],
  [406, 201, PENDING, MATCHED, "2025-04-30", null],
  [317, 201, ACTIVE, ACTIVE, null, "2024-01-01"],
  [469, 377, PENDING, PAST, null, "2025-07-04"],
  [472, 377, PENDING, PAST, null, "2025-07-04"],
  [585, 413, PENDING, MATCHED, "2025-10-09", null],
  [144, 610, null, MATCHED, "2026-05-05", null],
  [401, 260, ACTIVE, ACTIVE, null, "2025-05-01"],
  [177, 104, PENDING, PAST, null, "2024-08-30"],
  [232, 105, PENDING, MATCHED, "2024-08-21", null],
  [390, 315, null, MATCHED, "2025-04-02", null],
  [407, 319, MATCHED, MATCHED, "2025-04-22", null],
  [209, 42, PENDING, PAST, null, "2024-12-31"],
  [392, 341, MATCHED, PAST, null, "2025-12-31"],
  [339, 278, PENDING, MATCHED, "2025-03-20", null],
  [570, 278, MATCHED, PAST, null, "2026-03-05"],
  [253, 175, MATCHED, PAST, null, "2026-01-01"],
  [254, 228, PAST, ACTIVE, null, "2025-01-21"],
  [375, 278, ACTIVE, ACTIVE, null, "2025-06-01"],
  [649, 618, ACTIVE, PAST, null, "2026-08-10"],
  [561, 472, PENDING, ACTIVE, null, "2025-09-29"],
  [707, 634, MATCHED, PAST, null, "2026-09-01"],
  [321, 198, PENDING, MATCHED, "2024-12-13", null],
  [394, 198, PENDING, PAST, null, "2025-12-12"],
  [589, 690, PAST, ACTIVE, null, "2026-03-30"],
  [188, 20, PENDING, MATCHED, "2024-07-24", null],
  [756, 1001, MATCHED, PAST, null, "2026-09-29"],
  [388, 307, PENDING, MATCHED, "2025-03-25", null],
  [457, 273, PENDING, PAST, null, "2025-09-01"],
  [572, 413, PENDING, MATCHED, "2025-10-01", null],
  [599, 624, PENDING, MATCHED, "2026-02-24", null],
  [310, 159, PENDING, PAST, null, "2024-11-29"],
  [448, 362, PENDING, PAST, null, "2025-08-21"],
  [159, 193, PENDING, MATCHED, "2025-03-05", null],
];

export class ApplyDecemberMatchStatuses1797415160234
  implements MigrationInterface
{
  name = "ApplyDecemberMatchStatuses1797415160234";

  public async up(queryRunner: QueryRunner): Promise<void> {
    if (!isProd) {
      queryRunner.connection.logger.log(
        "info",
        "[december-matches] skipped: the pairs are prod ids",
      );
      return;
    }
    const { created, changed, skipped } = await applyDatedMatchChanges(
      queryRunner,
      DECEMBER_MATCH_CHANGES,
    );
    queryRunner.connection.logger.log(
      "info",
      `[december-matches] created ${created}, changed ${changed}, skipped ${skipped.length}${skipped.length ? `: ${skipped.join(", ")}` : ""}`,
    );
  }

  // Data correction: the overwritten statuses and timestamps aren't kept.
  public async down(): Promise<void> {}
}
