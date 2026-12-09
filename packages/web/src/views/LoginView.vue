<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRouter } from "vue-router";
import { useI18n } from "vue-i18n";
import { Check, Copy, Eye, EyeOff, LoaderCircle, TriangleAlert } from "lucide-vue-next";
import { useAuthStore } from "../stores/auth";
import { useRuntimeStore } from "../stores/runtime";
import { useLocaleStore } from "../stores/locale";
import { forgetToken, readRememberedToken, rememberToken } from "../lib/login-token";
import { safeInternalRedirect } from "../lib/redirect";
import BrandLogo from "../components/BrandLogo.vue";

const auth = useAuthStore();
const runtime = useRuntimeStore();
const locale = useLocaleStore();
const localMode = computed(() => runtime.loaded && runtime.config.hostMode === "local");
const router = useRouter();
const redirectTarget = () => safeInternalRedirect(router.currentRoute.value.query.redirect);
const { t, te } = useI18n();
const token = ref(readRememberedToken());
const remember = ref(token.value !== "");
watch(remember, (on) => { if (!on) forgetToken(); });
const pending = ref(false);
const revealed = ref(false);
const copied = ref(false);
const copiedFailed = ref(false);

const zh = () => locale.locale.startsWith("zh");
const copy = {
  errorHint: () => (zh() ? "修改后可直接重试。" : "Edit the token and try again."),
  copied: () => (zh() ? "已复制" : "Copied"),
  copyFailed: () => (zh() ? "复制失败" : "Copy failed"),
  rememberHint: () => (zh() ? "只保存在此浏览器，不会上传。" : "Stored only in this browser, never uploaded."),
  secure: () => (zh() ? "加密连接" : "Encrypted connection"),
};

let copyTimer: ReturnType<typeof setTimeout> | null = null;
function clearCopyFeedback(): void {
  if (copyTimer) clearTimeout(copyTimer);
  copyTimer = null;
  copied.value = false;
  copiedFailed.value = false;
}

// Landing here on a local host means the host description was misread — a 401/404
// latches the relay fallback, and nothing clears it on its own. Re-read it once; if
// this really is a local host that needs no token, send the reader back to the
// dashboard instead of showing a form that cannot do anything useful.
onMounted(async () => {
  const config = await runtime.recheck();
  if (config.hostMode === "local" && !config.auth.required) {
    auth.account = { username: "local" };
    await router.replace(redirectTarget());
  }
});
onBeforeUnmount(clearCopyFeedback);

// The CLI command that mints an access token on the host. Literal (not localized)
// because it is a command the user types verbatim.
const ADD_TOKEN_CMD = "xacpx-relay add token";

// The store records an error CODE (an ApiError code, or "request-failed" when
// the request never produced one). Translate the code; fall back to the generic
// message when the server sends one we have no string for.
const errorText = computed(() => {
  const code = auth.error;
  if (!code) return "";
  if (localMode.value && code === "invalid-token") return t("login.localInvalid");
  const key = `login.errors.${code}`;
  return te(key) ? t(key) : t("login.errors.fallback");
});

// A stale "invalid token" must not survive the moment the reader starts typing a
// different one: the alert narrates the previous attempt, not this one.
watch(token, () => { if (auth.error) auth.error = ""; });

// Enter submits the form natively. During an IME composition that Enter belongs to
// the input method (committing a candidate), so the form must stand down.
let composing = false;
function onComposition(start: boolean): void { composing = start; }
function onEnterKey(event: KeyboardEvent): void {
  const legacy = event as KeyboardEvent & { keyCode?: number };
  if (!composing && !event.isComposing && legacy.keyCode !== 229) return;
  event.preventDefault();
  event.stopPropagation();
}

async function submit() {
  if (pending.value || composing) return;
  pending.value = true;
  try {
    if (!(await auth.login(token.value))) return;
    if (remember.value) rememberToken(token.value);
    router.replace(redirectTarget());
  } finally {
    pending.value = false;
  }
}

async function copyCommand() {
  let ok = false;
  try {
    await navigator.clipboard.writeText(ADD_TOKEN_CMD);
    ok = true;
  } catch {
    // Same fallback the other copy affordances use: a hidden textarea still works
    // where the async clipboard API is unavailable (insecure origin, older Safari).
    let area: HTMLTextAreaElement | null = null;
    try {
      area = document.createElement("textarea");
      area.value = ADD_TOKEN_CMD;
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
</script>

<template>
  <!-- html/body/#app are a fixed 100% shell, so this route scrolls itself: on a
       landscape phone, or once the mobile keyboard eats the viewport, the form must
       still be reachable instead of being clipped by the shell. -->
  <div class="relative h-full overflow-hidden bg-bg">
    <!-- ambient depth: a faint brand glow + a vignetted grid, purely decorative.
         They sit outside the scroller so the backdrop stays put while the card moves. -->
    <div aria-hidden="true" class="login-glow"></div>
    <div aria-hidden="true" class="login-grid"></div>

    <div class="relative h-full overflow-y-auto overscroll-contain" data-test="login-scroll">
      <div class="flex min-h-full items-center justify-center px-4 pb-[calc(2.5rem+env(safe-area-inset-bottom))] pt-[calc(2.5rem+env(safe-area-inset-top))]">
        <div class="flex w-[23rem] max-w-full flex-col items-center">
          <!-- Brand lockup: the same mark the dashboard bar renders, so the two surfaces can
               never drift apart. `markOnly` because this page supplies its own title. -->
          <div class="mb-6 flex flex-col items-center gap-2.5">
            <BrandLogo mark-only :size="44" />
            <div class="flex flex-col items-center gap-1.5 text-center">
              <h1 class="text-base font-semibold tracking-tight text-fg">{{ localMode ? $t("login.localTitle") : "xacpx relay" }}</h1>
              <p class="text-xs text-fg-muted">{{ localMode ? $t("login.localSubtitle") : $t("login.subtitle") }}</p>
            </div>
          </div>

          <form
            data-test="login-window"
            class="relative w-full rounded-card bg-surface p-5 shadow-card ring-1 ring-hairline-strong sm:p-6"
            :aria-busy="pending ? 'true' : 'false'"
            :data-busy="pending ? 'true' : 'false'"
            @submit.prevent="submit"
          >
            <!-- Setup hint: what to do on the host, with the command it names. One hint
                 block, not a card inside the card — the command chip carries the emphasis. -->
            <div v-if="!localMode" class="mb-5">
              <p class="text-xs font-medium text-fg">{{ $t("login.setupHeading") }}</p>
              <div class="mt-2 flex items-center gap-1.5 rounded-input ui-well py-1 pl-2.5 pr-1">
                <code class="min-w-0 flex-1 truncate font-mono text-xs text-fg">{{ ADD_TOKEN_CMD }}</code>
                <button
                  type="button"
                  data-test="copy-command"
                  :title="$t('login.copyCommand')"
                  :aria-label="$t('login.copyCommand')"
                  class="grid h-7 w-7 shrink-0 place-items-center rounded-sm text-fg-muted transition-colors hover:bg-fill-hover hover:text-fg motion-reduce:transition-none [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:w-11"
                  @click="copyCommand"
                >
                  <Check v-if="copied" :size="14" aria-hidden="true" />
                  <Copy v-else :size="14" aria-hidden="true" />
                </button>
              </div>
              <p id="login-hint" class="mt-2 text-xs leading-relaxed text-fg-muted">
                {{ $t("login.runHint") }}
                <span v-if="copied || copiedFailed" class="font-medium" :class="copiedFailed ? 'text-danger-text' : 'text-run'" role="status" data-test="copy-command-state">
                  {{ copiedFailed ? copy.copyFailed() : copy.copied() }}
                </span>
              </p>
            </div>
            <p v-else id="login-hint" class="mb-5 text-xs leading-relaxed text-fg-muted">{{ $t("login.localRunHint") }}</p>

            <label for="access-token" class="mb-2 block text-xs font-medium text-fg">{{ $t("login.tokenLabel") }}</label>

            <!-- The field owns its focus frame through the wrapper: text inputs draw no halo of
                 their own (see style.css), so the ring lives on the container's :focus-within. -->
            <div class="token-field" :class="{ 'is-invalid': Boolean(auth.error) }">
              <input
                id="access-token"
                v-model="token"
                data-test="token-input"
                :type="revealed ? 'text' : 'password'"
                :placeholder="$t('login.tokenPlaceholder')"
                :aria-describedby="auth.error ? 'login-hint login-error' : 'login-hint'"
                :aria-invalid="auth.error ? 'true' : 'false'"
                autocomplete="off"
                autocapitalize="off"
                autocorrect="off"
                spellcheck="false"
                :disabled="pending"
                class="w-full rounded-input border border-hairline bg-bg py-2.5 pl-3 pr-12 font-mono text-sm tracking-[0.05em] text-fg placeholder:font-sans placeholder:tracking-normal placeholder:text-fg-muted transition-colors disabled:opacity-50 [@media(pointer:coarse)]:min-h-11"
                @compositionstart="onComposition(true)"
                @compositionend="onComposition(false)"
                @keydown.enter="onEnterKey"
              />
              <button
                type="button"
                data-test="toggle-visibility"
                :title="$t('login.toggleVisibility')"
                :aria-label="$t('login.toggleVisibility')"
                :aria-pressed="revealed"
                class="absolute right-1 top-1/2 grid h-8 w-8 -translate-y-1/2 place-items-center rounded-sm text-fg-muted transition-colors hover:bg-fill-hover hover:text-fg motion-reduce:transition-none [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:w-11"
                @click="revealed = !revealed"
              >
                <EyeOff v-if="revealed" :size="15" aria-hidden="true" />
                <Eye v-else :size="15" aria-hidden="true" />
              </button>
            </div>

            <label class="mt-3 flex min-h-9 cursor-pointer items-center gap-2 text-xs text-fg-muted [@media(pointer:coarse)]:min-h-11">
              <input
                v-model="remember"
                data-test="remember-token"
                type="checkbox"
                class="h-4 w-4 shrink-0 accent-accent"
                :disabled="pending"
              />
              <span class="min-w-0">
                {{ $t("login.remember") }}
                <span class="block text-[11px] text-fg-muted/80">{{ copy.rememberHint() }}</span>
              </span>
            </label>

            <!-- error -->
            <p
              v-if="auth.error"
              id="login-error"
              data-test="login-error"
              role="alert"
              aria-live="assertive"
              class="mt-3 flex items-start gap-1.5 rounded-input bg-danger/10 px-2.5 py-2 text-xs leading-relaxed text-danger-text"
            >
              <TriangleAlert :size="14" class="mt-0.5 shrink-0" aria-hidden="true" />
              <span class="min-w-0">
                {{ errorText }}
                <span class="mt-0.5 block text-[11px] text-danger-text/75">{{ copy.errorHint() }}</span>
              </span>
            </p>

            <button
              type="submit"
              data-test="signin"
              :disabled="pending"
              :aria-busy="pending ? 'true' : 'false'"
              class="mt-5 flex min-h-10 w-full items-center justify-center gap-2 rounded-btn bg-accent bg-[linear-gradient(180deg,rgba(255,255,255,0.16),rgba(255,255,255,0))] px-3 py-2.5 text-sm font-semibold text-on-accent shadow-btn transition-[transform,background-color] duration-150 ease-ui hover:bg-accent-hover active:scale-[0.98] motion-reduce:transition-none motion-reduce:active:scale-100 disabled:cursor-default disabled:opacity-50 disabled:shadow-none [@media(pointer:coarse)]:min-h-11"
            >
              <LoaderCircle v-if="pending" :size="14" class="animate-spin motion-reduce:animate-none" aria-hidden="true" />
              <span>{{ pending ? $t("login.signingIn") : $t("login.signIn") }}</span>
            </button>
          </form>

          <p class="mt-4 text-center text-[11px] text-fg-muted">{{ copy.secure() }}</p>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.login-glow {
  position: absolute;
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
  width: 32rem;
  height: 26rem;
  border-radius: 9999px;
  filter: blur(90px);
  opacity: 0.08;
  pointer-events: none;
  background:
    radial-gradient(circle at 35% 35%, #4f9bf5, transparent 60%),
    radial-gradient(circle at 65% 65%, #69d689, transparent 60%);
}
.login-grid {
  position: absolute;
  inset: 0;
  opacity: 0.225;
  pointer-events: none;
  background-image:
    linear-gradient(rgb(128 140 160 / 0.05) 1px, transparent 1px),
    linear-gradient(90deg, rgb(128 140 160 / 0.05) 1px, transparent 1px);
  background-size: 30px 30px;
  -webkit-mask-image: radial-gradient(circle at center, #000 25%, transparent 72%);
  mask-image: radial-gradient(circle at center, #000 25%, transparent 72%);
}
/* The token field's focus frame: a hairline that warms and a 2px accent halo, drawn
   by the container so the input itself keeps the app's no-frame rule. Errors reuse
   the same geometry in the danger hue instead of stacking a second box. */
.token-field {
  position: relative;
  border-radius: var(--r-input, 0.625rem);
  transition: box-shadow var(--dur-base) var(--ease), border-color var(--dur-base) var(--ease);
}
.token-field:focus-within {
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent) 26%, transparent);
}
.token-field.is-invalid :deep(input) {
  border-color: color-mix(in srgb, var(--danger) 55%, var(--hairline));
}
.token-field.is-invalid:focus-within {
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--danger) 22%, transparent);
}
@media (prefers-reduced-motion: reduce) {
  .token-field { transition: none; }
}
</style>
