<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useI18n } from "vue-i18n";
import { Check, Copy, LoaderCircle, TriangleAlert } from "lucide-vue-next";
import { ApiError, api } from "../api/client";
import { useAuthStore } from "../stores/auth";
import { useLocaleStore } from "../stores/locale";
import BrandLogo from "../components/BrandLogo.vue";
import UiButton from "../components/UiButton.vue";

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const locale = useLocaleStore();
const { t, te } = useI18n();

const code = typeof route.params.code === "string" ? route.params.code : "";

type State = "idle" | "pending" | "success" | "error";
const state = ref<State>(code ? "idle" : "error");
const errorKey = ref(code ? "" : "invite.errorInvalid");
const token = ref("");
const username = ref("");
const copied = ref(false);
const copiedFailed = ref(false);
const signingIn = ref(false);

let copyTimer: ReturnType<typeof setTimeout> | null = null;
function clearCopyFeedback(): void {
  if (copyTimer) clearTimeout(copyTimer);
  copyTimer = null;
  copied.value = false;
  copiedFailed.value = false;
}
onBeforeUnmount(clearCopyFeedback);

// An error left over from the login page belongs to a token that is not this page's.
// Landing here, and redeeming, both start from a clean slate.
onMounted(() => { auth.error = ""; });

const zh = computed(() => locale.locale.startsWith("zh"));
const copy = computed(() => ({
  copied: zh.value ? "已复制" : "Copied",
  copyFailed: zh.value ? "复制失败" : "Copy failed",
  retry: zh.value ? "重试" : "Retry",
  signingIn: zh.value ? "登录中…" : "Signing in…",
  singleUse: zh.value ? "一次性邀请" : "Single-use invite",
  signinFailed: zh.value ? "登录失败" : "Sign-in failed",
}));

/** Only a terminal verdict (bad / expired / already used code) hides the retry: the
 *  other failures are transient and the same single-use code can be presented again. */
const canRetry = computed(() => state.value === "error" && errorKey.value !== "invite.errorInvalid");

// Redeem strictly on click — never on mount: link previews and crawlers
// fetching the URL must not burn the single-use code.
async function redeem() {
  if (state.value === "pending") return;
  state.value = "pending";
  try {
    const res = await api.post<{ token: string; username: string }>("/api/invites/redeem", { code });
    token.value = res.token;
    username.value = res.username;
    auth.error = "";
    state.value = "success";
  } catch (e) {
    errorKey.value =
      e instanceof ApiError && e.code === "invalid-code" ? "invite.errorInvalid"
      : e instanceof ApiError && e.code === "too-many-attempts" ? "invite.errorRateLimited"
      : "invite.errorGeneric";
    state.value = "error";
  }
}

/** Retry runs the same redeem, so the busy lock above still holds: one click, one request. */
function retry(): void {
  if (!canRetry.value) return;
  void redeem();
}

async function copyToken() {
  let ok = false;
  try {
    await navigator.clipboard.writeText(token.value);
    ok = true;
  } catch {
    // Same fallback as the other copy affordances in this app: works on insecure
    // origins and older browsers where the async clipboard API is missing.
    let area: HTMLTextAreaElement | null = null;
    try {
      area = document.createElement("textarea");
      area.value = token.value;
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.append(area);
      area.select();
      ok = typeof document.execCommand === "function" && document.execCommand("copy");
    } catch {
      ok = false;
    } finally {
      // Always tear the hidden field down, even when append/select/execCommand throws: a
      // focused leftover textarea would swallow the next keystroke.
      area?.remove();
    }
  }
  copied.value = ok;
  copiedFailed.value = !ok;
  if (copyTimer) clearTimeout(copyTimer);
  copyTimer = setTimeout(clearCopyFeedback, 1600);
}

async function signIn() {
  if (signingIn.value) return;
  signingIn.value = true;
  try {
    if (await auth.login(token.value)) router.replace("/");
  } finally {
    signingIn.value = false;
  }
}

/** Sign-in failures carry an error CODE, the same vocabulary the login page translates. */
const signInError = computed(() => {
  const code = auth.error;
  if (!code) return "";
  const key = `login.errors.${code}`;
  return te(key) ? t(key) : t("login.errors.fallback");
});

/** The one primary action on this page: the same sheen + button shadow recipe as
 *  UiButton's primary, written out because these CTAs carry their own layout. */
const PRIMARY =
  "flex min-h-10 w-full items-center justify-center gap-2 rounded-btn bg-accent bg-[linear-gradient(180deg,rgba(255,255,255,0.16),rgba(255,255,255,0))] px-3 py-2 text-sm font-medium text-on-accent shadow-btn transition-colors hover:bg-accent-hover motion-reduce:transition-none disabled:cursor-not-allowed disabled:opacity-40 disabled:shadow-none [@media(pointer:coarse)]:min-h-11";
</script>

<template>
  <!-- One centred precision card, the same family as LoginView: no fake window
       chrome, no terminal cosplay. The invite code is still monospace because it
       IS a code — that is the only thing that stays machine-typed. The page owns its
       own scroller because the SPA root is a fixed-height shell. -->
  <div class="relative h-full overflow-hidden bg-bg">
    <div aria-hidden="true" class="invite-glow"></div>

    <div class="relative h-full overflow-y-auto overscroll-contain" data-test="invite-scroll">
      <div class="flex min-h-full items-center justify-center px-4 pb-[calc(2.5rem+env(safe-area-inset-bottom))] pt-[calc(2.5rem+env(safe-area-inset-top))]">
        <div
          data-test="invite-window"
          class="relative w-[24rem] max-w-full overflow-hidden rounded-card bg-surface p-5 shadow-card ring-1 ring-hairline-strong sm:p-6"
          :aria-busy="state === 'pending' || signingIn ? 'true' : 'false'"
          :data-state="state"
        >
          <div class="mb-4 flex items-center justify-between gap-3">
            <BrandLogo />
            <span class="rounded-full border border-hairline px-2 py-0.5 text-[11px] font-medium text-fg-muted">{{ copy.singleUse }}</span>
          </div>

          <!-- error state -->
          <template v-if="state === 'error'">
            <p data-test="invite-error" role="alert" aria-live="assertive" class="flex items-start gap-2 rounded-lg border border-hairline bg-danger/[0.07] px-3 py-2 text-sm text-danger-text">
              <TriangleAlert :size="15" class="mt-0.5 shrink-0" aria-hidden="true" />
              <span class="min-w-0">{{ $t(errorKey) }}</span>
            </p>
            <div class="mt-4 flex flex-wrap items-center gap-3">
              <UiButton v-if="canRetry" data-test="invite-retry" variant="secondary" @click="retry">{{ copy.retry }}</UiButton>
              <RouterLink
                to="/login"
                data-test="back-to-login"
                class="inline-block py-1 text-xs font-medium text-fg-muted underline-offset-2 transition-colors hover:text-fg hover:underline motion-reduce:transition-none [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:py-3"
              >{{ $t("invite.backToLogin") }}</RouterLink>
            </div>
          </template>

          <!-- success state: show the token exactly once -->
          <template v-else-if="state === 'success'">
            <p class="text-sm font-semibold tracking-tight text-fg">{{ username }}</p>
            <p class="mb-1.5 mt-4 text-xs font-medium text-fg-muted">{{ $t("invite.tokenLabel") }}</p>
            <div class="flex items-center gap-1.5">
              <code
                data-test="invite-token"
                class="min-w-0 flex-1 select-all break-all rounded-input ui-well px-3 py-2 font-mono text-ui tracking-[0.03em] text-fg"
              >{{ token }}</code>
              <button
                type="button"
                data-test="copy-token"
                :title="$t('invite.copyToken')"
                :aria-label="$t('invite.copyToken')"
                class="grid h-8 w-8 shrink-0 place-items-center rounded-btn border border-hairline bg-raised/75 shadow-btn-raised transition-colors hover:bg-raised motion-reduce:transition-none dark:bg-white/[0.06] dark:hover:bg-white/[0.11] [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:w-11"
                :class="copied ? 'text-run' : 'text-fg-muted hover:text-fg'"
                @click="copyToken"
              >
                <Check v-if="copied" :size="15" aria-hidden="true" />
                <Copy v-else :size="15" aria-hidden="true" />
              </button>
            </div>
            <p v-if="copied || copiedFailed" class="mt-1.5 text-xs font-medium" :class="copiedFailed ? 'text-danger-text' : 'text-run'" role="status" data-test="copy-token-state">
              {{ copiedFailed ? copy.copyFailed : copy.copied }}
            </p>
            <p data-test="not-shown-again" class="mt-3 flex items-start gap-1.5 text-xs font-medium text-warn">
              <TriangleAlert :size="13" class="mt-0.5 shrink-0" aria-hidden="true" />
              <span class="min-w-0">{{ $t("invite.notShownAgain") }}</span>
            </p>
            <p class="mt-2 text-xs leading-relaxed text-fg-muted">{{ $t("invite.connectorHint") }}</p>

            <p v-if="auth.error" data-test="signin-error" role="alert" aria-live="assertive" class="mt-3 flex items-start gap-1.5 text-xs text-danger-text">
              <TriangleAlert :size="13" class="mt-0.5 shrink-0" aria-hidden="true" />
              <span class="min-w-0">{{ signInError }}</span>
            </p>

            <button
              type="button"
              data-test="signin"
              :disabled="signingIn"
              :aria-busy="signingIn ? 'true' : 'false'"
              :class="PRIMARY"
              class="mt-5"
              @click="signIn"
            >
              <LoaderCircle v-if="signingIn" :size="14" class="animate-spin motion-reduce:animate-none" aria-hidden="true" />
              <span>{{ signingIn ? copy.signingIn : $t("invite.signIn") }}</span>
            </button>
          </template>

          <!-- idle / pending state -->
          <template v-else>
            <p class="text-sm font-semibold tracking-tight text-fg">{{ $t("invite.heading") }}</p>
            <p class="mt-1.5 text-xs leading-relaxed text-fg-muted">{{ $t("invite.explainer") }}</p>
            <button
              type="button"
              data-test="redeem"
              :disabled="state === 'pending'"
              :aria-busy="state === 'pending' ? 'true' : 'false'"
              :class="PRIMARY"
              class="mt-5"
              @click="redeem"
            >
              <LoaderCircle v-if="state === 'pending'" :size="14" class="animate-spin motion-reduce:animate-none" aria-hidden="true" />
              <span>{{ state === "pending" ? $t("invite.redeeming") : $t("invite.redeem") }}</span>
            </button>
            <!-- Leaving must not cost a redeem: a wrong link, or a code meant for someone
                 else, should not force the reader to burn it just to get out. -->
            <RouterLink
              to="/login"
              data-test="invite-idle-back-to-login"
              class="mt-3 block text-center text-xs font-medium text-fg-muted underline-offset-2 transition-colors hover:text-fg hover:underline motion-reduce:transition-none [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:py-3"
            >{{ $t("invite.backToLogin") }}</RouterLink>
          </template>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* One soft brand wash behind the card. No grid, no fake terminal: the card is the
   subject, so the backdrop only has to keep the card from floating on flat grey. */
.invite-glow {
  position: absolute;
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
  width: 32rem;
  height: 26rem;
  border-radius: 9999px;
  filter: blur(90px);
  opacity: 0.16;
  pointer-events: none;
  background:
    radial-gradient(circle at 35% 35%, #4f9bf5, transparent 60%),
    radial-gradient(circle at 65% 65%, #69d689, transparent 60%);
}
</style>
