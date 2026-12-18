import { MigrationInterface, QueryRunner } from 'typeorm';

export class Ads1797629492329 implements MigrationInterface {
  name = 'Ads1797629492329';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "ads" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "kind" character varying(10) NOT NULL, "title" character varying NOT NULL, "videoUrl" character varying, "imageUrl" character varying, "linkUrl" character varying, "skipAfterSeconds" integer NOT NULL DEFAULT '10', "priority" integer NOT NULL DEFAULT '0', "active" boolean NOT NULL DEFAULT true, "startsAt" TIMESTAMP WITH TIME ZONE, "endsAt" TIMESTAMP WITH TIME ZONE, "impressions" integer NOT NULL DEFAULT '0', "clicks" integer NOT NULL DEFAULT '0', "createdAt" TIMESTAMP NOT NULL DEFAULT now(), "updatedAt" TIMESTAMP NOT NULL DEFAULT now(), CONSTRAINT "PK_a7af7d1998037a97076f758fc23" PRIMARY KEY ("id"))`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "ads"`);
  }
}
