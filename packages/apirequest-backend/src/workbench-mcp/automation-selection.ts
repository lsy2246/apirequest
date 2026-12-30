import { resolvePlanSelection, type PublicationFolder } from '@apirequest/data';
import type { Prisma } from 'src/generated/prisma/client';

// Read the complete case index, independent of search results and lazy UI pages.
// Request bodies and encrypted case contents are loaded only by the runner.
export async function automationSelection(tx: Prisma.TransactionClient, ownerUid: string) {
  const [collections, requests] = await Promise.all([
    tx.userCollection.findMany({
      where: { userUid: ownerUid },
      select: { id: true, parentID: true },
    }),
    tx.userRequest.findMany({
      where: {
        userUid: ownerUid, type: 'REST',
        OR: [{ workbenchCases: { is: null } }, { workbenchCases: { is: { ownerUid } } }],
      },
      select: { id: true, collectionID: true, workbenchCases: { select: { summary: true } } },
    }),
  ]);
  const nodes = new Map<string, PublicationFolder>(
    collections.map(({ id }) => [id, { id, name: '', folders: [], requests: [] }]),
  );
  const roots: PublicationFolder[] = [];
  for (const { id, parentID } of collections) {
    const node = nodes.get(id)!;
    if (parentID) nodes.get(parentID)?.folders.push(node);
    else roots.push(node);
  }
  const cases: Record<string, { id: string }[]> = {};
  for (const { id, collectionID, workbenchCases } of requests) {
    nodes.get(collectionID)?.requests.push({ id, name: '' });
    cases[id] = (workbenchCases?.summary ?? []) as { id: string }[];
  }
  return (config: Parameters<typeof resolvePlanSelection>[0], editing = false) =>
    resolvePlanSelection(config, roots, cases, editing);
}
