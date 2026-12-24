import { runMutation, runGQLQuery, runGQLSubscription } from "~/helpers/backend/GQLClient";

import { CreateUserEnvironmentDocument, CreateUserEnvironmentMutation, CreateUserEnvironmentMutationVariables, UpdateUserEnvironmentMutation, UpdateUserEnvironmentMutationVariables, UpdateUserEnvironmentDocument, DeleteUserEnvironmentMutation, DeleteUserEnvironmentMutationVariables, DeleteUserEnvironmentDocument, ClearGlobalEnvironmentsMutation, ClearGlobalEnvironmentsMutationVariables, ClearGlobalEnvironmentsDocument, CreateUserGlobalEnvironmentMutation, CreateUserGlobalEnvironmentMutationVariables, CreateUserGlobalEnvironmentDocument, GetGlobalEnvironmentsDocument, GetGlobalEnvironmentsQueryVariables, GetGlobalEnvironmentsQuery, GetUserEnvironmentsDocument, UserEnvironmentCreatedDocument, UserEnvironmentUpdatedDocument, UserEnvironmentDeletedDocument } from "~/helpers/backend/graphql";

export const createUserEnvironment = (name: string, variables: string) =>
  runMutation<
    CreateUserEnvironmentMutation,
    CreateUserEnvironmentMutationVariables,
    ""
  >(CreateUserEnvironmentDocument, {
    name,
    variables,
  })()

// 普通环境直接传变量数组，全局环境传 { variables }，两者都已序列化。
export const updateUserEnvironment = (
  id: string,
  name: string,
  variables: string
) =>
  runMutation<
    UpdateUserEnvironmentMutation,
    UpdateUserEnvironmentMutationVariables,
    ""
  >(UpdateUserEnvironmentDocument, {
    id,
    name,
    variables,
  })

export const deleteUserEnvironment = (id: string) =>
  runMutation<
    DeleteUserEnvironmentMutation,
    DeleteUserEnvironmentMutationVariables,
    ""
  >(DeleteUserEnvironmentDocument, {
    id,
  })

export const clearGlobalEnvironmentVariables = (id: string) =>
  runMutation<
    ClearGlobalEnvironmentsMutation,
    ClearGlobalEnvironmentsMutationVariables,
    ""
  >(ClearGlobalEnvironmentsDocument, {
    id,
  })()

export const getUserEnvironments = () =>
  runGQLQuery({
    query: GetUserEnvironmentsDocument,
    variables: {},
  })

export const getGlobalEnvironments = () =>
  runGQLQuery<
    GetGlobalEnvironmentsQuery,
    GetGlobalEnvironmentsQueryVariables,
    "user_environment/global_env_does_not_exist"
  >({
    query: GetGlobalEnvironmentsDocument,
    variables: {},
  })

export const createUserGlobalEnvironment = (variables: string) =>
  runMutation<
    CreateUserGlobalEnvironmentMutation,
    CreateUserGlobalEnvironmentMutationVariables,
    ""
  >(CreateUserGlobalEnvironmentDocument, {
    variables,
  })()

export const runUserEnvironmentCreatedSubscription = () =>
  runGQLSubscription({
    query: UserEnvironmentCreatedDocument,
    variables: {},
  })

export const runUserEnvironmentUpdatedSubscription = () =>
  runGQLSubscription({
    query: UserEnvironmentUpdatedDocument,
    variables: {},
  })

export const runUserEnvironmentDeletedSubscription = () =>
  runGQLSubscription({
    query: UserEnvironmentDeletedDocument,
    variables: {},
  })
