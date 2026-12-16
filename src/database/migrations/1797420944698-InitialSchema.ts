import { MigrationInterface, QueryRunner } from 'typeorm';

export class InitialSchema1797420944698 implements MigrationInterface {
  name = 'InitialSchema1797420944698';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "users" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "email" character varying NOT NULL, "displayName" character varying NOT NULL, "avatar" text, "passwordHash" character varying NOT NULL, "createdAt" TIMESTAMP NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP NOT NULL DEFAULT now(), CONSTRAINT "UQ_97672ac88f789774dd47f7c8be3" UNIQUE ("email"), CONSTRAINT "PK_a3ffb1c0c8416b9fc6f907b7433" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE TABLE "watch_progress" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "userId" uuid NOT NULL, "mediaType" character varying(5) NOT NULL, "tmdbId" integer NOT NULL, "imdbId" character varying, "title" character varying NOT NULL, "posterUrl" character varying, "backdropUrl" character varying, "season" integer, "episode" integer, "position" double precision NOT NULL, "duration" double precision NOT NULL, "infoHash" character varying, "releaseName" character varying, "createdAt" TIMESTAMP NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP NOT NULL DEFAULT now(), CONSTRAINT "PK_801581ad1b82f180fb37ea79167" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_8824215a073debd4fcaef8b740" ON "watch_progress"  ("userId") `,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "IDX_db28d911857204f0886041aca5" ON "watch_progress"  ("userId", "mediaType", "tmdbId") `,
    );
    await queryRunner.query(
      `CREATE TABLE "watchlist" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "userId" uuid NOT NULL, "mediaType" character varying(5) NOT NULL, "tmdbId" integer NOT NULL, "title" character varying NOT NULL, "posterUrl" character varying, "releaseDate" character varying, "voteAverage" double precision NOT NULL DEFAULT '0', "createdAt" TIMESTAMP NOT NULL DEFAULT now(), CONSTRAINT "PK_0c8c0dbcc8d379117138e71ad5b" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_03878f3f177c680cc195900f80" ON "watchlist"  ("userId") `,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "IDX_f85dad7f8931c8a71f1363ae42" ON "watchlist"  ("userId", "mediaType", "tmdbId") `,
    );
    await queryRunner.query(
      `CREATE TABLE "liked" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "userId" uuid NOT NULL, "mediaType" character varying(5) NOT NULL, "tmdbId" integer NOT NULL, "title" character varying NOT NULL, "posterUrl" character varying, "releaseDate" character varying, "voteAverage" double precision NOT NULL DEFAULT '0', "createdAt" TIMESTAMP NOT NULL DEFAULT now(), CONSTRAINT "PK_f0637caae0534b74e922179052f" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `CREATE INDEX "IDX_4331bd5ffff346ca620b32f928" ON "liked"  ("userId") `,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "IDX_9df2f9768605f56f56f855f665" ON "liked"  ("userId", "mediaType", "tmdbId") `,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX "public"."IDX_9df2f9768605f56f56f855f665"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_4331bd5ffff346ca620b32f928"`,
    );
    await queryRunner.query(`DROP TABLE "liked"`);
    await queryRunner.query(
      `DROP INDEX "public"."IDX_f85dad7f8931c8a71f1363ae42"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_03878f3f177c680cc195900f80"`,
    );
    await queryRunner.query(`DROP TABLE "watchlist"`);
    await queryRunner.query(
      `DROP INDEX "public"."IDX_db28d911857204f0886041aca5"`,
    );
    await queryRunner.query(
      `DROP INDEX "public"."IDX_8824215a073debd4fcaef8b740"`,
    );
    await queryRunner.query(`DROP TABLE "watch_progress"`);
    await queryRunner.query(`DROP TABLE "users"`);
  }
}
