import {
  ApiDocumentGet,
  ApiVolunteerGet,
  EntityTableName,
  Lang,
  OptionItem,
} from "need4deed-sdk";
import { EntityManager, FindOptionsWhere, Not } from "typeorm";
import { CDNBaseUrl } from "../../../config/constants";
import { dataSource } from "../../../data/data-source";
import Comment from "../../../data/entity/comment.entity";
import Document from "../../../data/entity/document.entity";
import Timeline from "../../../data/entity/timeline.entity";
import VolunteerLeadFrom from "../../../data/entity/volunteer/volunteer-lead-from.entity";
import Volunteer from "../../../data/entity/volunteer/volunteer.entity";
import { getRepository } from "../../../data/utils";
import { volunteerSerializer } from "../../../services";
import { maskPii } from "../pii/mask";
import { CallerVisibility } from "../pii/visible-persons";
import { CommentReadScope, commentReadWhere } from "./comment-read-scope";
import { findVolunteerIdsActiveFromOnetimer } from "./onetimer-active-period";
import { getOptions } from "./option";
import { addTranslatedFields } from "./translation";

export async function getVolunteerComments(
  volunteer: Volunteer,
  readScope: CommentReadScope = "all",
) {
  if (readScope === "none") {
    return [];
  }
  const commentRepository = getRepository(dataSource, Comment);
  const relations = ["user", "user.person"];
  const base: FindOptionsWhere<Comment> = {
    entityType: EntityTableName.VOLUNTEER,
    entityId: volunteer.id,
  };
  const comments = await commentRepository.find({
    where: readScope === "all" ? base : commentReadWhere(base, readScope),
    order: { updatedAt: "DESC" },
    relations,
  });

  return comments;
}

export async function getTimedEvents(
  volunteer: Volunteer,
  includeLeadFrom = false,
) {
  const timelineRepository = getRepository(dataSource, Timeline);
  const events = await timelineRepository.find({
    where: {
      targetEntityType: EntityTableName.VOLUNTEER,
      targetEntityId: volunteer.id,
      ...(includeLeadFrom
        ? {}
        : { contentEntityType: Not(EntityTableName.LEAD) }),
    },
    order: { timestamp: "DESC" },
  });

  return events;
}

export async function fetchVolunteerById(
  id: number,
  isoCode: Lang,
  relations: string[],
  maskContext?: CallerVisibility | null,
  commentReadScope: CommentReadScope = "all",
  includeLeadFrom = false,
): Promise<ApiVolunteerGet | null> {
  const volunteerRepository = getRepository(dataSource, Volunteer);

  const volunteer = await volunteerRepository.findOne({
    where: { id },
    relations,
    relationLoadStrategy: "query",
  });

  if (!volunteer) {
    return null;
  }

  await addTranslatedFields([volunteer], isoCode);

  const [timedEvents, comments, activeFromOnetimer, linkedAgents, leadFrom] =
    await Promise.all([
      getTimedEvents(volunteer, includeLeadFrom),
      getVolunteerComments(volunteer, commentReadScope),
      findVolunteerIdsActiveFromOnetimer(volunteerRepository.manager, [
        volunteer.id,
      ]),
      findLinkedAgents(volunteerRepository.manager, volunteer.id, maskContext),
      includeLeadFrom ? getVolunteerLeadFrom(volunteer.id, isoCode) : undefined,
    ]);

  if (maskContext) {
    maskPii(volunteer, maskContext);
    if (commentReadScope === "all") {
      maskPii(comments, maskContext);
    }
  }

  return {
    ...volunteerSerializer(volunteer, comments, timedEvents),
    activeFromOnetimer: activeFromOnetimer.has(volunteer.id),
    linkedAgents,
    ...(leadFrom === undefined ? {} : { leadFrom }),
  };
}

async function getVolunteerLeadFrom(
  volunteerId: number,
  isoCode: Lang,
): Promise<OptionItem[]> {
  const answers = await dataSource.getRepository(VolunteerLeadFrom).find({
    where: { volunteerId },
    relations: { leadFrom: true },
    order: { leadFromId: "ASC" },
  });
  if (!answers.length) {
    return [];
  }
  const options = await getOptions(EntityTableName.LEAD, isoCode);
  const titles = new Map(
    options[EntityTableName.LEAD]?.map(({ id, title }) => [id, title]),
  );
  return answers.map(({ leadFrom }) => ({
    id: leadFrom.id,
    title: titles.get(leadFrom.id) ?? leadFrom.title,
  }));
}

async function findLinkedAgents(
  manager: EntityManager,
  volunteerId: number,
  maskContext: CallerVisibility | null | undefined,
): Promise<OptionItem[]> {
  const rows: { id: number; title: string }[] = await manager.query(
    `SELECT a.id, a.title FROM volunteer_agent_link l
       JOIN agent a ON a.id = l.agent_id
      WHERE l.volunteer_id = $1
      ORDER BY a.title, a.id`,
    [volunteerId],
  );
  return rows
    .map(({ id, title }) => ({ id: Number(id), title }))
    .filter(({ id }) => !maskContext || maskContext.agentIds.has(id));
}

export const mockDocumentUrl = `${CDNBaseUrl}/dev/test_pdf.pdf`;

export function getDocumentUrl(_s3Key: string, volunteerId: number): string {
  return `${process.env.MOCK_VOLUNTEER_DOC_S3_UPLOAD_URL}/volunteer/${volunteerId}/doc/download?url=${encodeURIComponent(mockDocumentUrl)}`;
}

export async function getVolunteerDocuments(
  volunteerId: number,
): Promise<ApiDocumentGet[]> {
  const documentRepository = getRepository(dataSource, Document);
  const volunteerDocuments =
    (await documentRepository.find({ where: { volunteerId } })) || [];

  const apiDocuments: ApiDocumentGet[] = volunteerDocuments.map(
    (doc): ApiDocumentGet => ({
      id: doc.id,
      type: doc.type,
      originalName: doc.originalName,
      url: getDocumentUrl(doc.s3Key, volunteerId),
      mimeType: doc.mimeType,
      createdAt: doc.createdAt,
    }),
  );

  return apiDocuments;
}
