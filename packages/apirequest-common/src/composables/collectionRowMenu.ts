import { nextTick, ref, shallowRef } from "vue"
import type { TippyComponent } from "vue-tippy"

export function useCollectionRowMenu() {
  const menuOpen = ref(false)
  const options = shallowRef<TippyComponent | null>(null)

  async function openMenu() {
    menuOpen.value = true
    await nextTick()
    // VueTippy fills its content slot on the tick after mounting.
    await nextTick()
    options.value?.tippy?.show()
  }

  function closeMenu() {
    options.value?.tippy?.hide()
  }

  function toggleMenu() {
    if (options.value?.tippy?.state.isVisible) closeMenu()
    else openMenu()
  }

  return { menuOpen, options, openMenu, closeMenu, toggleMenu }
}
