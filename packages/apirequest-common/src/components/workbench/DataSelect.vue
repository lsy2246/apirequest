<template>
  <button
    type="button"
    class="trigger"
    :class="{ compact: menu }"
    ref="trigger"
    :aria-label="label"
    :aria-haspopup="menu ? 'menu' : 'listbox'"
    :aria-expanded="open"
    @click="toggle"
    @keydown.down.prevent="toggle"
  >
    <component v-if="selected?.icon" :is="selected.icon" />
    <span :title="selected?.label">{{
      selected?.label || placeholder || "请选择"
    }}</span
    ><Chevron />
  </button>
  <div
    ref="panel"
    popover="auto"
    class="choices"
    @toggle="open = panel?.matches(':popover-open') ?? false"
    @keydown.down.prevent="step(1)"
    @keydown.up.prevent="step(-1)"
    @keydown.enter.prevent="choose(index)"
    @keydown.esc.prevent.stop="close"
  >
    <input
      v-if="!menu && !noSearch"
      ref="search"
      v-model="query"
      type="search"
      :placeholder="'搜索' + label"
      :aria-label="'搜索' + label"
      @input="index = 0"
    />
    <div :role="menu ? 'menu' : 'listbox'" :aria-label="label">
      <button
        v-for="(item, i) in shown"
        :key="item.value"
        type="button"
        :role="menu ? 'menuitem' : 'option'"
        :aria-selected="menu ? undefined : item.value === modelValue"
        @focus="index = i"
        :class="{ hovered: i === index }"
        @mousemove="index = i"
        @click="choose(i)"
        :style="{ paddingLeft: 10 + (item.depth || 0) * 14 + 'px' }"
      >
        <component v-if="item.icon" :is="item.icon" /><span :title="item.label"
          >{{ item.label
          }}<small v-if="item.detail">{{ item.detail }}</small></span
        ><Check v-if="item.value === modelValue" />
      </button>
      <p v-if="!shown.length">无匹配项</p>
    </div>
  </div>
</template>
<script setup lang="ts">
import { computed, ref, nextTick, type Component } from "vue"
import Chevron from "~icons/lucide/chevron-down"
import Check from "~icons/lucide/check"
const props = defineProps<{
  modelValue: string
  label: string
  placeholder?: string
  menu?: boolean
  noSearch?: boolean
  options: {
    value: string
    label: string
    detail?: string
    icon?: Component
    depth?: number
  }[]
}>()
const emit = defineEmits<{ (e: "update:modelValue", value: string): void }>()
const open = ref(false),
  trigger = ref<HTMLButtonElement>(),
  panel = ref<HTMLElement>(),
  search = ref<HTMLInputElement>(),
  query = ref(""),
  index = ref(0)
const selected = computed(() =>
  props.options.find((o) => o.value === props.modelValue)
)
const shown = computed(() =>
  props.options.filter((o) =>
    (o.label + " " + o.value)
      .toLowerCase()
      .includes(query.value.toLowerCase().trim())
  )
)
function step(offset: number) {
  const n = shown.value.length
  if (!n) return
  index.value = (index.value + offset + n) % n
  const item = panel.value?.querySelectorAll("button")[index.value]
  // 只滚动选项列表，避免连带滚动表单和侧边栏。
  const list = item?.parentElement
  if (item && list) {
    const offset =
      item.getBoundingClientRect().top - list.getBoundingClientRect().top
    if (offset < 0) list.scrollTop += offset
    else if (offset + item.offsetHeight > list.clientHeight)
      list.scrollTop += offset + item.offsetHeight - list.clientHeight
  }
  if (props.menu || props.noSearch) item?.focus({ preventScroll: true })
}
function close() {
  panel.value?.hidePopover()
  trigger.value?.focus()
}
function choose(i: number) {
  if (shown.value[i]) {
    emit("update:modelValue", shown.value[i].value)
    close()
  }
}
async function toggle() {
  if (open.value) return close()
  query.value = ""
  const box = trigger.value!.getBoundingClientRect(),
    el = panel.value!
  const above =
    innerHeight - box.bottom < (props.menu || props.noSearch ? 142 : 266) &&
    box.top > innerHeight - box.bottom
  const width = Math.min(innerWidth - 16, Math.max(216, box.width))
  // 原生浮层与对话框处于同一顶层，避免目录和滚动容器裁切选项。
  Object.assign(el.style, {
    width: width + "px",
    left:
      Math.max(
        8,
        Math.min(
          props.menu ? box.right - width : box.left,
          innerWidth - width - 8
        )
      ) + "px",
    top: above ? "auto" : box.bottom + 4 + "px",
    bottom: above ? innerHeight - box.top + 4 + "px" : "auto",
    maxHeight:
      Math.min(286, (above ? box.top : innerHeight - box.bottom) - 12) + "px",
  })
  el.showPopover()
  await nextTick()
  index.value = Math.max(0, shown.value.indexOf(selected.value!))
  step(0)
  search.value?.focus()
}
</script>
<style scoped>
button,
input {
  background: var(--primary-color);
  color: inherit;
  border: 1px solid var(--divider-color);
  border-radius: 7px;
  padding: 7px 9px;
  min-width: 0;
  width: 100%;
}
button {
  display: flex;
  align-items: center;
  gap: 6px;
  text-align: left;
}
span {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  flex: 1;
}
svg {
  width: 15px;
  height: 15px;
  flex-shrink: 0;
  color: var(--secondary-light-color);
}
.trigger.compact {
  width: auto;
  flex: none;
  padding: 8px 10px;
  gap: 8px;
}
.choices {
  position: fixed;
  margin: 0;
  padding: 6px;
  overflow: hidden;
  color: var(--secondary-color);
  background: var(--primary-color);
  border: 1px solid var(--divider-color);
  border-radius: 10px;
  box-shadow: 0 6px 24px #0002;
  font-size: 13px;
}
.choices:popover-open {
  display: flex;
  flex-direction: column;
  gap: 5px;
}
[role="listbox"],
[role="menu"] {
  overflow: auto;
  overscroll-behavior: contain;
}
small {
  display: block;
  color: var(--secondary-light-color);
  font-size: 12px;
}
[role="menuitem"] span {
  font-weight: 500;
}
[role="menuitem"] small {
  font-weight: 400;
}
[role="menuitem"]:focus {
  outline: none;
}
.choices button {
  border: 0;
}
.hovered,
.trigger:hover {
  background: var(--primary-light-color);
}
[aria-selected="true"],
[aria-selected="true"] svg {
  color: var(--accent-color);
}
p {
  padding: 8px;
}
</style>
