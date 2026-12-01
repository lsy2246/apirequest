import { BehaviorSubject, ReplaySubject } from "rxjs"
import { readonly, ref } from "vue"
import type {
  AuthEvent,
  AuthPlatformDef,
  HoppUser,
} from "@apirequest/common/platform/auth"

const owner: HoppUser = {
  uid: "workbench-local-owner-v1",
  displayName: "本地工作区",
  email: null,
  photoURL: null,
  emailVerified: true,
}
const currentUser$ = new BehaviorSubject<HoppUser>(owner)
const authEvents$ = new ReplaySubject<AuthEvent>(1)
authEvents$.next({ event: "login", user: owner })
const state = readonly(ref<"ready">("ready"))

export const def: AuthPlatformDef = {
  localSessionState: state,
  getCurrentUserStream: () => currentUser$,
  getProbableUserStream: () => currentUser$,
  getAuthEventsStream: () => authEvents$,
  getCurrentUser: () => owner,
  getProbableUser: () => owner,
  async performAuthInit() {},
  getBackendHeaders: () => ({ "X-Workbench-Local": "1" }),
  getGQLClientOptions: () => ({ fetchOptions: { credentials: "omit" } }),
  axiosPlatformConfig: () => ({
    adapter: "fetch",
    withCredentials: false,
    headers: { "X-Workbench-Local": "1" },
  }),
  willBackendHaveAuthError: () => false,
  onBackendGQLClientShouldReconnect(callback) {
    callback()
  },
  getDevOptsBackendIDToken: () => null,
  async waitProbableLoginToConfirm() {},
}
