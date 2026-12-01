import { validate } from "class-validator";
import { FastifyInstance, FastifyPluginOptions } from "fastify";
import { ApiPersonGet, ApiRepresentativePatch, UserRole } from "need4deed-sdk";
import { FindOptionsWhere } from "typeorm";
import {
  BadRequestError,
  NotFoundError,
  UnauthorizedError,
} from "../../config";
import { dataSource } from "../../data/data-source";
import AgentPerson from "../../data/entity/m2m/agent-person";
import Person, { PersonCreateType } from "../../data/entity/person.entity";
import { getRepository } from "../../data/utils";
import logger from "../../logger";
import { dtoParsePerson, dtoSerializePerson } from "../../services";
import { idParamSchema, responseSchema } from "../schema";
import { newPersonSchema, personResponseSchema } from "../schema/person.schema";
import { responseErrors } from "../schema/responseErrors";
import { ParamsId, ReplyData } from "../types";
import { getAgentPersonRepresentative } from "../utils/data/get-agent-person-representative";
import { updatePersonAddress } from "../utils/data/update-person-address";
import {
  excludeHiddenPersons,
  isPersonHiddenFromStaff,
} from "../utils/pii/volunteer-visibility";

export default async function personRoutes(
  fastify: FastifyInstance,
  _options: FastifyPluginOptions,
) {
  const schema = {
    response: {
      200: {
        type: "object",
        properties: {
          message: { type: "string" },
          data: {
            type: "array",
            items: personResponseSchema,
          },
        },
        required: ["message", "data"],
      },
      ...responseErrors,
    },
  };

  fastify.get<{
    Reply: {
      message: string;
      data?: Array<Person>;
    };
  }>(
    "/",
    { schema, onRequest: [fastify.authenticate({ role: UserRole.ADMIN })] },
    async (request, reply) => {
      try {
        const personRepository = fastify.db.personRepository;
        const where: FindOptionsWhere<Person> = {};
        await excludeHiddenPersons(request, where);
        const persons = await personRepository.find({ where });
        return { message: "List of persons", data: persons };
      } catch (error) {
        logger.error(`Error fetching persons: ${error}`);
        return reply.status(500).send({
          message: "Internal server error.",
        });
      }
    },
  );

  fastify.get(
    "/:id",
    { schema, onRequest: [fastify.authenticate()] },
    async (request, reply) => {
      try {
        const personId = (request.params as { id: string }).id;
        const parsedPersonId = Number(personId);
        if (isNaN(parsedPersonId) || parsedPersonId <= 0) {
          return reply
            .status(400)
            .send({ message: "Invalid person ID provided." });
        }

        const user = request.authUser!;

        if (user.role !== UserRole.ADMIN && user.personId !== parsedPersonId) {
          return reply
            .status(403)
            .send({ message: "Insufficient permissions." });
        }

        const person =
          user.personId === parsedPersonId ||
          !(await isPersonHiddenFromStaff(request, parsedPersonId))
            ? await fastify.db.personRepository.findOne({
                where: { id: parsedPersonId },
              })
            : null;

        if (!person) {
          return reply
            .status(404)
            .send(`Person id:${parsedPersonId} not found.`);
        }

        return {
          message: `Details for person ${personId}`,
          data: [person],
        };
      } catch (error) {
        logger.error(`Authentication error: ${error.message}`);
        return reply.status(500).send({ message: "Internal server error." });
      }
    },
  );

  fastify.patch<{
    Params: ParamsId;
    Reply: ReplyData<ApiPersonGet>;
    Body: ApiRepresentativePatch;
  }>(
    "/:id",
    {
      onRequest: [fastify.authenticate()],
      schema: {
        params: idParamSchema,
        body: { $ref: "ApiRepresentativePatch#" },
        response: responseSchema("ApiPersonGet#"),
      },
    },
    async (request, reply) => {
      const personId = request.params.id;
      const authUser = request.authUser!;

      if (authUser.role !== UserRole.ADMIN && authUser.personId !== personId) {
        throw new UnauthorizedError("Insufficient permissions.");
      }
      if (
        authUser.personId !== personId &&
        (await isPersonHiddenFromStaff(request, personId))
      ) {
        throw new NotFoundError(`Person with id ${personId} not found.`);
      }

      const person = await fastify.db.personRepository.findOne({
        where: { id: personId },
        relations: ["address.postcode"],
      });

      if (!person) {
        throw new NotFoundError(`Person with id ${personId} not found.`);
      }

      const { address, role, agentId, ...personFields } = request.body;

      let membership = null;
      if (role !== undefined) {
        if (!agentId) {
          throw new BadRequestError(
            "agentId is required to update a representative's role.",
          );
        }
        membership = await getAgentPersonRepresentative(personId, agentId);
        if (!membership) {
          throw new NotFoundError(
            `No active agent membership found for person ${personId} at agent ${agentId}.`,
          );
        }
      }

      const changesAddress = Boolean(
        address &&
          (address.street !== undefined ||
            address.city !== undefined ||
            address.postcode),
      );
      const changesPerson = Object.keys(personFields).length > 0;

      if (changesAddress || changesPerson || membership) {
        await dataSource.transaction(async (manager) => {
          if (changesAddress && address) {
            await updatePersonAddress(person.id, address, manager);
          }
          if (changesPerson) {
            await getRepository(manager, Person).save({
              id: person.id,
              ...dtoParsePerson(personFields),
            });
          }
          if (membership && role !== undefined) {
            membership.role = role;
            await getRepository(manager, AgentPerson).save(membership);
          }
        });
      }

      const updatedPerson =
        changesAddress || changesPerson
          ? await fastify.db.personRepository.findOneOrFail({
              where: { id: person.id },
              relations: ["address.postcode"],
            })
          : person;

      const data = dtoSerializePerson(updatedPerson);

      return reply
        .status(200)
        .send({ message: "Person updated successfully.", data });
    },
  );

  fastify.post<{
    Body: PersonCreateType;
    Reply: { message: string; errors?: string[]; data?: Person };
  }>(
    "/",
    {
      onRequest: [fastify.authenticate({ role: UserRole.COORDINATOR })],
      schema: {
        body: newPersonSchema,
        response: {
          201: {
            type: "object",
            properties: {
              message: { type: "string" },
              data: personResponseSchema,
            },
            required: ["message", "data"],
          },
          ...responseErrors,
        },
      },
    },
    async (request, reply) => {
      const personRepository = fastify.db.personRepository;
      const personData = request.body;

      const newPerson = new Person(personData);

      const errors = await validate(newPerson);
      if (errors.length > 0) {
        logger.error(
          `Person entity validation errors (class-validator): ${JSON.stringify(
            errors.map(({ property, constraints }) => ({
              property,
              constraints,
            })),
          )}`,
        );
        return reply.status(400).send({
          message: "Entity validation failed during creation",
          errors: errors.flatMap((err) => Object.values(err.constraints || {})),
        });
      }

      try {
        const savedPerson = await personRepository.save(newPerson);
        return reply.status(201).send({
          message: "Successfully created a new person",
          data: savedPerson,
        });
      } catch (error) {
        logger.error(`Error creating person: ${error}`);
        if (error.code === "23505" && error.detail.includes("email")) {
          return reply
            .status(409)
            .send({ message: "Person with this email already exists." });
        }
        return reply.status(500).send({
          message: "Internal server error.",
        });
      }
    },
  );
}
