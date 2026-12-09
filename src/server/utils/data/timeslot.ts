import { ApiAvailability, Occasionally, OccasionalType } from "need4deed-sdk";
import { DataSource, EntityManager, FindOptionsWhere } from "typeorm";
import { BadRequestError } from "../../../config";
import { dataSource } from "../../../data/data-source";
import Onetimer from "../../../data/entity/opportunity/onetimer.entity";
import Timeslot from "../../../data/entity/time/timeslot.entity";
import { getRepository, getRRULE, getStartEnd } from "../../../data/utils";

export async function getTimeslot(
  timeslotData: Partial<Timeslot>,
): Promise<Timeslot> {
  const timeslotRepository = getRepository(dataSource, Timeslot);

  let timeslot = await timeslotRepository.findOneBy(timeslotData);
  if (!timeslot) {
    timeslot = new Timeslot(timeslotData);
  }

  return timeslot;
}

export async function getOrCreateTimeslot(
  availabilityObject: ApiAvailability,
  manager = dataSource.manager,
): Promise<Timeslot> {
  const errorMsg = "Invalid availability object to get or create timeslot";

  const { day, daytime } = availabilityObject;
  if (!day || !daytime) {
    throw new BadRequestError(errorMsg);
  }

  let payload: FindOptionsWhere<Timeslot> | Partial<Timeslot>;

  const isOccasional = Object.values(Occasionally).includes(
    day as Occasionally,
  );

  if (isOccasional) {
    payload = Object.values(OccasionalType).includes(daytime as OccasionalType)
      ? { occasional: daytime as OccasionalType }
      : null;
  } else {
    const rrule = getRRULE(day);
    const { start, end } = getStartEnd(daytime) || {
      start: null,
      end: null,
    };
    if (rrule && start && end) {
      payload = { rrule, start, end };
    }
  }

  if (!payload) {
    throw new BadRequestError(errorMsg);
  }

  const repositoryTimeslot = getRepository(manager, Timeslot);
  let timeslot = await repositoryTimeslot.findOne({ where: payload });

  if (timeslot) {
    return timeslot;
  }

  timeslot = new Timeslot({ ...(payload as Partial<Timeslot>) });
  await repositoryTimeslot.save(timeslot);

  return timeslot;
}

export async function upsertOnetimer(
  existingOnetimerId: number | undefined,
  date: Date,
  manager: DataSource | EntityManager = dataSource,
): Promise<Pick<Onetimer, "id" | "date">> {
  const repository = getRepository(manager, Onetimer);
  if (existingOnetimerId) {
    await repository.update(existingOnetimerId, { date });
    return { id: existingOnetimerId, date };
  }
  const onetimer = new Onetimer({ date });
  await repository.save(onetimer);
  return onetimer;
}
