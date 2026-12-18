import { MigrationInterface, QueryRunner } from 'typeorm';

export class AdsBannerToggles1797631977231 implements MigrationInterface {
  name = 'AdsBannerToggles1797631977231';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "ad_settings" ADD "squareBannersEnabled" boolean NOT NULL DEFAULT true`,
    );
    await queryRunner.query(
      `ALTER TABLE "ad_settings" ADD "rectangleBannersEnabled" boolean NOT NULL DEFAULT true`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "ad_settings" DROP COLUMN "rectangleBannersEnabled"`,
    );
    await queryRunner.query(
      `ALTER TABLE "ad_settings" DROP COLUMN "squareBannersEnabled"`,
    );
  }
}
