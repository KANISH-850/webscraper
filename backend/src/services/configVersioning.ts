import { PrismaClient } from '@prisma/client';
import { ExtractionPlan } from './aiPlanner';

const prisma = new PrismaClient();

export async function createConfigVersion(params: {
  scraperId: string;
  plan: ExtractionPlan;
  repairMethod: string;
  validationOutcome: string;
  activate?: boolean;
}) {
  return prisma.$transaction(async (tx) => {
    const latest = await tx.scraperConfigVersion.findFirst({
      where: { scraper_id: params.scraperId },
      orderBy: { version_number: 'desc' },
    });

    const nextVersion = latest ? latest.version_number + 1 : 1;
    const parentVersion = latest ? latest.version_number : null;

    const selectorsMap: Record<string, string> = {
      container_selector: params.plan.container_selector,
    };
    for (const f of params.plan.fields || []) {
      selectorsMap[f.name] = f.selector;
    }

    if (params.activate) {
      await tx.scraperConfigVersion.updateMany({
        where: { scraper_id: params.scraperId, is_active: true },
        data: { is_active: false },
      });
    }

    return tx.scraperConfigVersion.create({
      data: {
        scraper_id: params.scraperId,
        version_number: nextVersion,
        parent_version: parentVersion,
        extraction_config: JSON.stringify(params.plan),
        selectors: JSON.stringify(selectorsMap),
        repair_method: params.repairMethod,
        validation_outcome: params.validationOutcome,
        is_active: Boolean(params.activate),
      },
    });
  });
}

export async function getActiveConfigVersion(scraperId: string) {
  return prisma.scraperConfigVersion.findFirst({
    where: { scraper_id: scraperId, is_active: true },
    orderBy: { version_number: 'desc' },
  });
}

export async function getVersionHistory(scraperId: string) {
  return prisma.scraperConfigVersion.findMany({
    where: { scraper_id: scraperId },
    orderBy: { version_number: 'desc' },
  });
}

export async function rollbackToVersion(scraperId: string, versionNumber: number) {
  return prisma.$transaction(async (tx) => {
    const target = await tx.scraperConfigVersion.findFirst({
      where: { scraper_id: scraperId, version_number: versionNumber },
    });
    if (!target) {
      throw new Error(`Version ${versionNumber} not found for scraper ${scraperId}`);
    }

    await tx.scraperConfigVersion.updateMany({
      where: { scraper_id: scraperId, is_active: true },
      data: { is_active: false },
    });

    return tx.scraperConfigVersion.update({
      where: { id: target.id },
      data: { is_active: true },
    });
  });
}
