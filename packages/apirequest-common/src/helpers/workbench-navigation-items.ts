export const workbenchNavigationItems = [
  { to: "/", icon: "panels-top-left", label: "workbench.api_management" },
  { to: "/capture", icon: "radar", label: "workbench_capture.title", capture: true },
  { to: "/environments", icon: "layers", label: "tab.environments" },
  { to: "/automation", icon: "workflow", label: "workbench.automation" },
  { to: "/documentation", icon: "book-open", label: "workbench.documentation" },
  { to: "/data", icon: "table-2", label: "workbench.data" },
  { to: "/mock", icon: "server", label: "workbench.mock" },
  { to: "/history", icon: "rotate-ccw-clock", label: "tab.history" },
  { to: "/ai-access", icon: "bot", label: "workbench_mcp.title" },
  { to: "/settings", icon: "settings", label: "navigation.settings", required: true },
] as const
