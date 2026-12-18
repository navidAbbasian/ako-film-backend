import { MigrationInterface, QueryRunner } from 'typeorm';

export class AdsPlacementSettings1797630757671 implements MigrationInterface {
  name = 'AdsPlacementSettings1797630757671';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE "ad_settings" ("id" integer NOT NULL, "prerollEnabled" boolean NOT NULL DEFAULT true, "bannersEnabled" boolean NOT NULL DEFAULT true, "bannerIntervalMinutes" integer NOT NULL DEFAULT '0', "bannerDurationSeconds" integer NOT NULL DEFAULT '0', "updatedAt" TIMESTAMP NOT NULL DEFAULT now(), CONSTRAINT "PK_dda72972fcc9f2ab921276b4b2d" PRIMARY KEY ("id"))`,
    );
    await queryRunner.query(
      `ALTER TABLE "ads" ADD "placement" character varying(10) NOT NULL DEFAULT 'rectangle'`,
    );
    await queryRunner.query(
      `ALTER TABLE "ads" ADD "skips" integer NOT NULL DEFAULT '0'`,
    );
    await queryRunner.query(
      `ALTER TABLE "ads" ADD "completes" integer NOT NULL DEFAULT '0'`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "ads" DROP COLUMN "completes"`);
    await queryRunner.query(`ALTER TABLE "ads" DROP COLUMN "skips"`);
    await queryRunner.query(`ALTER TABLE "ads" DROP COLUMN "placement"`);
    await queryRunner.query(`DROP TABLE "ad_settings"`);
  }
}
