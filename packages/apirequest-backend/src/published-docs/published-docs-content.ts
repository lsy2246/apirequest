import { restRequestPayload } from 'src/rest-request-payload';
import {
  isGQLRequest,
  publicationID,
  type PublicationFolder,
  type PublishedFolderInfo,
  type PublishedSectionContent,
} from '@apirequest/data';
import type { CollectionFolder } from 'src/types/CollectionFolder';

function sectionID(
  item: { id?: string; _ref_id?: string; name: string },
  type: 'folder' | 'request',
) {
  return publicationID(item) || `${type}-${item.name}`;
}

export function publishedFolderInfo(
  folder: CollectionFolder,
): PublishedFolderInfo {
  return {
    id: sectionID(folder, 'folder'),
    name: folder.name,
    data: folder.data,
  };
}

export function publishedDirectory(
  folder: CollectionFolder,
): PublicationFolder {
  return {
    id: sectionID(folder, 'folder'),
    name: folder.name,
    folders: folder.folders.map(publishedDirectory),
    requests: folder.requests.map((request) => ({
      id: sectionID(request, 'request'),
      name: request.name,
      method: isGQLRequest(request) ? 'GraphQL' : request.method,
    })),
  };
}

export function findPublishedSection(
  root: CollectionFolder,
  section: string,
): PublishedSectionContent | undefined {
  function visit(
    folder: CollectionFolder,
    ancestors: PublishedFolderInfo[],
  ): PublishedSectionContent | undefined {
    const info = publishedFolderInfo(folder);
    if (section === info.id) return { type: 'folder', folder: info, ancestors };
    const parents = [...ancestors, info];
    for (const child of folder.folders) {
      const result = visit(child, parents);
      if (result) return result;
    }
    const request = folder.requests.find(
      (candidate) => sectionID(candidate, 'request') === section,
    );
    if (request) return { type: 'request', request, ancestors: parents };
  }

  return visit(root, []);
}

export function withoutPublishedVariableValues(
  variables: unknown,
  keys: ReadonlySet<string>,
) {
  if (!keys.size || !Array.isArray(variables)) return variables;
  return variables.map((variable) => {
    if (!variable || typeof variable !== 'object' || !keys.has(variable.key))
      return variable;
    return {
      ...variable,
      ...('value' in variable ? { value: '' } : {}),
      ...('initialValue' in variable ? { initialValue: '' } : {}),
      ...('currentValue' in variable ? { currentValue: '' } : {}),
    };
  });
}

export function publishedFolderWithoutVariableValues(
  folder: PublishedFolderInfo,
  keys: ReadonlySet<string>,
): PublishedFolderInfo {
  if (!keys.size || !folder.data) return folder;
  try {
    const data = JSON.parse(folder.data);
    if (!data || typeof data !== 'object' || !Array.isArray(data.variables))
      return folder;
    return {
      ...folder,
      data: JSON.stringify({
        ...data,
        variables: withoutPublishedVariableValues(data.variables, keys),
      }),
    };
  } catch {
    return { ...folder, data: undefined };
  }
}

export function publishedRequestWithoutVariableValues(
  rawRequest: unknown,
  keys: ReadonlySet<string>,
) {
  const request = restRequestPayload(rawRequest);
  if (
    !keys.size ||
    !request ||
    typeof request !== 'object' ||
    !('requestVariables' in request)
  )
    return request;
  return {
    ...request,
    requestVariables: withoutPublishedVariableValues(
      request.requestVariables,
      keys,
    ),
  };
}

export function publishedTreeWithoutVariableValues(
  tree: CollectionFolder,
  keys: ReadonlySet<string>,
): CollectionFolder {
  return {
    ...tree,
    data: publishedFolderWithoutVariableValues(tree, keys).data,
    requests: tree.requests.map((request) =>
      publishedRequestWithoutVariableValues(request, keys),
    ),
    folders: tree.folders.map((folder) =>
      publishedTreeWithoutVariableValues(folder, keys),
    ),
  };
}
