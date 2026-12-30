import { workbenchWasmAssets, workbenchChunks } from "./build-chunks"
import { randomUUID } from "node:crypto"
import { defineConfig, loadEnv, normalizePath, type Plugin } from "vite"
import { APP_INFO, META_TAGS } from "./meta"
import { viteStaticCopy as StaticCopy } from "vite-plugin-static-copy"
import generateSitemap from "vite-plugin-pages-sitemap"
import HtmlConfig from "vite-plugin-html-config"
import Vue from "@vitejs/plugin-vue"
import VueI18n from "@intlify/unplugin-vue-i18n/vite"
import Components from "unplugin-vue-components/vite"
import Icons from "unplugin-icons/vite"
import Inspect from "vite-plugin-inspect"
import { VitePWA } from "vite-plugin-pwa"
import Pages from "vite-plugin-pages"
import Layouts from "vite-plugin-vue-layouts"
import IconResolver from "unplugin-icons/resolver"
import { FileSystemIconLoader } from "unplugin-icons/loaders"
import * as path from "path"
import { readdir, readFile, writeFile } from "node:fs/promises"
import { promisify } from "node:util"
import { brotliCompress, constants, gzip } from "node:zlib"
import Unfonts from "unplugin-fonts/vite"
import ImportMetaEnv from "@import-meta-env/unplugin"
import { workbenchCapture } from "./capture/plugin"
import { workbenchNavigationItems } from "../apirequest-common/src/helpers/workbench-navigation-items"
import { icons as navigationIcons } from "@iconify-json/lucide"
import { workbench, workbench_capture, workbench_mcp, tab, navigation } from "../apirequest-common/locales/cn.json"

const nativeBuild = process.env.WORKBENCH_NATIVE_BUILD === "true"
const ENV = nativeBuild
  ? process.env
  : loadEnv("development", path.resolve(__dirname, "../../"), "VITE_")
const captureEnv = nativeBuild
  ? {}
  : loadEnv(
      "development",
      path.resolve(__dirname, "../../"),
      "APIREQUEST_CAPTURE_"
    )
const captureEnabled =
  !nativeBuild &&
  !!captureEnv.APIREQUEST_CAPTURE_EXECUTABLE &&
  !!captureEnv.APIREQUEST_CAPTURE_CA_DIR
const webCaptureEnabled = captureEnabled || ENV.VITE_WORKBENCH_CAPTURE === "true"

function canonicalLocalWorkspace(): Plugin {
  return {
    name: "canonical-local-workspace",
    configureServer(server) {
      if (!URL.canParse(ENV.VITE_BASE_URL)) return

      const base = new URL(ENV.VITE_BASE_URL)
      const loopbackHosts = ["localhost", "127.0.0.1", "[::1]"]
      if (
        !loopbackHosts.includes(base.hostname) ||
        !["http:", "https:"].includes(base.protocol)
      )
        return

      const aliases = new Set(
        loopbackHosts
          .filter((host) => host !== base.hostname)
          .map((host) => (base.port ? `${host}:${base.port}` : host))
      )

      server.middlewares.use((request, response, next) => {
        if (
          (request.method !== "GET" && request.method !== "HEAD") ||
          !request.headers.host ||
          !aliases.has(request.headers.host.toLowerCase()) ||
          !request.url?.startsWith("/") ||
          !request.headers.accept?.includes("text/html")
        ) {
          next()
          return
        }

        // 单人模式只接受配置的工作台来源。导航时统一回环别名，保留路径和查询参数。
        response.writeHead(307, {
          Location: base.origin + request.url,
          "Cache-Control": "no-store",
        })
        response.end()
      })
    },
  }
}

export default defineConfig({
  envPrefix: process.env.HOPP_ALLOW_RUNTIME_ENV ? "VITE_BUILDTIME_" : "VITE_",
  envDir: nativeBuild ? false : path.resolve(__dirname, "../../"),
  // TODO: Migrate @apirequest/data to full ESM
  define: {
    // For 'util' polyfill required by dep of '@apidevtools/swagger-parser'
    "process.env": {},
    "import.meta.env.VITE_WORKBENCH_WEB": JSON.stringify(!nativeBuild),
    "import.meta.env.VITE_WORKBENCH_NATIVE": JSON.stringify(nativeBuild),
    "import.meta.env.VITE_WORKBENCH_CAPTURE": JSON.stringify(webCaptureEnabled),
    "process.platform": '"browser"',
  },
  server: {
    port: 3000,
  },
  preview: {
    port: 3000,
  },
  publicDir: path.resolve(__dirname, "../apirequest-common/public"),
  build: {
    sourcemap: !nativeBuild,
    emptyOutDir: true,
    rollupOptions: {
      maxParallelFileOps: 2,
      output: { manualChunks: workbenchChunks() },
    },
  },
  worker: {
    format: "es",
  },
  resolve: {
    alias: {
      // Config files
      "tailwind.config.cjs": path.resolve(
        __dirname,
        "../apirequest-common/tailwind.config.cjs"
      ),
      "postcss.config.cjs": path.resolve(
        __dirname,
        "../apirequest-common/postcss.config.cjs"
      ),

      // TODO: Maybe leave ~ only for individual apps and not use on common
      // Common package aliases
      "~": path.resolve(__dirname, "../apirequest-common/src"),
      "@apirequest/common": path.resolve(__dirname, "../apirequest-common/src"),

      // Common (shared) modules (legacy - TODO: migrate these to @common/*)
      "@composables": path.resolve(
        __dirname,
        "../apirequest-common/src/composables"
      ),
      "@modules": path.resolve(__dirname, "../apirequest-common/src/modules"),
      "@services": path.resolve(__dirname, "../apirequest-common/src/services"),
      "@components": path.resolve(
        __dirname,
        "../apirequest-common/src/components"
      ),
      "@helpers": path.resolve(__dirname, "../apirequest-common/src/helpers"),
      "@platform": path.resolve(__dirname, "../apirequest-common/src/platform"),
      "@functional": path.resolve(
        __dirname,
        "../apirequest-common/src/helpers/functional"
      ),
      "@workers": path.resolve(__dirname, "../apirequest-common/src/workers"),

      // Application layer
      "@app/platform": path.resolve(__dirname, "./src/platform"),
      "@app/services": path.resolve(__dirname, "./src/services"),
      "@app/components": path.resolve(__dirname, "./src/components"),
      "@app/composables": path.resolve(__dirname, "./src/composables"),
      "@app/helpers": path.resolve(__dirname, "./src/helpers"),
      "@app/api": path.resolve(__dirname, "./src/api"),

      // Node.js polyfills
      stream: "stream-browserify",
      util: "util",
      querystring: "qs",
    },
    dedupe: ["vue"],
  },
  plugins: [
    workbenchWasmAssets(),
    captureEnabled &&
      workbenchCapture(
        ENV.VITE_BASE_URL,
        ENV.VITE_BACKEND_GQL_URL,
        captureEnv.APIREQUEST_CAPTURE_EXECUTABLE,
        captureEnv.APIREQUEST_CAPTURE_CA_DIR
      ),
    nativeBuild && {
      name: "workbench-native-entry",
      load(id) {
        const file = normalizePath(id.split("?")[0])
        const commonBackend = normalizePath(
          path.resolve(__dirname, "../apirequest-common/src/helpers/backend")
        )
        const webGenerated = normalizePath(
          path.resolve(__dirname, "./src/api/generated")
        )
        // 也约束已生成过网页版文件的开发机，避免本地构建掩盖原生依赖。
        if (
          file === `${commonBackend}/graphql.ts` ||
          file === `${commonBackend}/backend-schema.json` ||
          file.startsWith(`${webGenerated}/`)
        ) {
          this.error(
            `Native frontend cannot import web GraphQL output: ${file}`
          )
        }
      },
      transformIndexHtml: {
        order: "pre",
        handler: (html) =>
          html.replace('src="/src/main.ts"', 'src="/src/native.ts"'),
      },
    },
    canonicalLocalWorkspace(),
    Inspect(), // go to url -> /__inspect
    HtmlConfig({
      metas: META_TAGS(ENV),
    }),
    Vue(),
    Pages({
      routeStyle: "nuxt",
      dirs: ["../apirequest-common/src/pages", "./src/pages"],
      importMode: "async",
      exclude: nativeBuild
        ? ["**/__tests__/**", "access-tokens.vue", "view/**"]
        : ["**/__tests__/**"],
      onRoutesGenerated(routes) {
        if (nativeBuild) return
        generateSitemap({
          routes,
          nuxtStyle: true,
          allowRobots: true,
          dest: ".sitemap-gen",
          hostname: ENV.VITE_BASE_URL,
        })
      },
    }),
    !nativeBuild &&
      StaticCopy({
        targets: [
          {
            src: normalizePath(path.resolve(__dirname, "./.sitemap-gen/*")),
            dest: ".",
          },
        ],
      }),
    Layouts({
      layoutsDirs: "../apirequest-common/src/layouts",
      defaultLayout: "default",
    }),
    VueI18n({
      runtimeOnly: false,
      compositionOnly: true,
      include: [path.resolve(__dirname, "locales")],
    }),
    Components({
      dts: nativeBuild ? false : "../apirequest-common/src/components.d.ts",
      dirs: ["../apirequest-common/src/components"],
      directoryAsNamespace: true,
      resolvers: [
        IconResolver({
          prefix: "icon",
          customCollections: ["hopp", "auth", "brands"],
        }),
        (compName: string) => {
          if (["HoppButtonPrimary", "HoppButtonSecondary"].includes(compName))
            return {
              name: compName,
              from: normalizePath(
                path.resolve(
                  __dirname,
                  "../apirequest-common/src/helpers/ui-buttons"
                )
              ),
            }
          if (compName.startsWith("Hopp"))
            return { name: compName, from: "@apirequest/ui" }
          else return undefined
        },
      ],
      types: [
        {
          from: "vue-tippy",
          names: ["Tippy"],
        },
      ],
    }),
    Icons({
      compiler: "vue3",
      customCollections: {
        hopp: FileSystemIconLoader("../apirequest-common/assets/icons"),
        auth: FileSystemIconLoader("../apirequest-common/assets/icons/auth"),
        brands: FileSystemIconLoader(
          "../apirequest-common/assets/icons/brands"
        ),
      },
    }),
    VitePWA({
      // 桌面资源随安装包升级，禁用浏览器的离线缓存避免载入旧版界面。
      disable: nativeBuild,
      useCredentials: true,
      manifest: {
        name: APP_INFO.name,
        short_name: APP_INFO.name,
        description: APP_INFO.shortDescription,
        start_url: "/?source=pwa",
        id: "/?source=pwa",
        protocol_handlers: [
          {
            protocol: "web+apirequest",
            url: "/%s",
          },
          {
            protocol: "web+hopp",
            url: "/%s",
          },
        ],
        background_color: APP_INFO.app.background,
        theme_color: APP_INFO.app.background,
        icons: [
          {
            src: "/icons/pwa-16x16.png",
            sizes: "16x16",
            type: "image/png",
          },
          {
            src: "/icons/pwa-32x32.png",
            sizes: "32x32",
            type: "image/png",
          },
          {
            src: "/icons/pwa-128x128.png",
            sizes: "128x128",
            type: "image/png",
          },
          {
            src: "/icons/pwa-192x192.png",
            sizes: "192x192",
            type: "image/png",
          },
          {
            src: "/icons/pwa-256x256.png",
            sizes: "256x256",
            type: "image/png",
          },
          {
            src: "/icons/pwa-512x512.png",
            sizes: "512x512",
            type: "image/png",
          },
          {
            src: "/icons/pwa-1024x1024.png",
            sizes: "1024x1024",
            type: "image/png",
          },
        ],
      },
      registerType: "prompt",
      workbox: {
        // A normal refresh must fetch the current deployment, even when another
        // tab still has an older application open. Do not reload editing tabs.
        skipWaiting: true,
        clientsClaim: true,
        navigateFallback: undefined,
        // Only precache the manifest and icons supplied by the PWA plugin.
        // Navigation and hashed assets use the runtime strategies below.
        globPatterns: [],
        runtimeCaching: [{
          urlPattern: ({ url, sameOrigin, request }) => sameOrigin &&
            url.pathname.startsWith("/assets/") &&
            (["script", "style", "font", "worker"].includes(request.destination) ||
              /^\/assets\/jq-[\w-]+\.wasm$/.test(url.pathname)),
          handler: "CacheFirst",
          options: {
            cacheName: "apirequest-immutable-assets",
            // Opening the request editor and its scripts loads over 150 assets.
            expiration: { maxEntries: 256, maxAgeSeconds: 7 * 24 * 3600 },
          },
        }, {
          urlPattern: ({ request, url }) => request.mode === "navigate" &&
            !/^\/(?:v1|graphql|mock|health|assets)(?:\/|$)/.test(url.pathname),
          handler: "NetworkFirst",
          options: { cacheName: "apirequest-pages" },
        }],
        cleanupOutdatedCaches: true,
        maximumFileSizeToCacheInBytes: 15728640, // 15 MB
        navigateFallbackDenylist: [
          /robots.txt/,
          /sitemap.xml/,
          /discord/,
          /telegram/,
          /beta/,
          /careers/,
          /newsletter/,
          /twitter/,
          /github/,
          /announcements/,
          /admin/,
          /backend/,
        ],
      },
    }),
    {
      name: "workbench-first-paint",
      apply: "build",
      // 每次 Web 构建都产生独立入口，即使只更新了后端契约，也无需维护兼容级别。
      augmentChunkHash(chunk) {
        if (!nativeBuild && chunk.isEntry && chunk.facadeModuleId?.endsWith("/index.html"))
          return randomUUID()
      },
      transformIndexHtml: {
        order: "post",
        async handler(html, context) {
          if (nativeBuild) return html

          const [template, startupCSS, navCSS] = await Promise.all(
            [
              "workbench-startup.html",
              "workbench-startup.css",
              "../apirequest-common/assets/scss/workbench-navigation.css",
            ].map((file) => readFile(path.resolve(__dirname, file), "utf8"))
          )
          const labels = { workbench, workbench_capture, workbench_mcp, tab, navigation }
          const escapeHTML = (value: string) =>
            value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;")
          const links = workbenchNavigationItems
            .filter((item) => !("capture" in item) || webCaptureEnabled)
            .map(({ to, icon, label }) => {
              const [group, key] = label.split(".")
              const translations: Record<string, unknown> = labels[group as keyof typeof labels]
              const name = translations[key]
              if (typeof name !== "string") throw new Error(`Missing startup navigation label: ${label}`)
              const { body, width, height } = navigationIcons.icons[icon]
              return `<a href="${to}" class="workbench-nav-link"><svg viewBox="0 0 ${width ?? navigationIcons.width} ${height ?? navigationIcons.height}" width="19" height="19" aria-hidden="true">${body}</svg><span>${escapeHTML(name)}</span></a>`
            })
            .join("")
          const startup = template
            .replace("{{nav-label}}", () => escapeHTML(workbench.navigation))
            .replace("{{nav-links}}", () => links)

          const bundle = context.bundle ?? {}
          const entry = html.match(/<script\b[^>]*\bsrc="(\/assets\/index-[\w-]+\.js)"/i)?.[1]
          const pageAssets: Record<string, string[]> = {}
          for (const chunk of Object.values(bundle)) {
            if (chunk.type !== "chunk") continue
            const pages = chunk.moduleIds.flatMap((id) => {
              const page = normalizePath(id).match(
                /\/apirequest-common\/src\/pages\/([^?]+)\.vue(?:\?|$)/
              )?.[1]
              return page && !page.includes("__tests__") ? [page] : []
            })
            if (!pages.length) continue
            const assets = new Set<string>()
            const collect = (file: string) => {
              if (assets.has(file)) return
              const dependency = bundle[file]
              if (dependency?.type !== "chunk") return
              assets.add(file)
              dependency.imports.forEach(collect)
            }
            collect(chunk.fileName)
            for (const page of pages) {
              pageAssets[page === "index" ? "/" : `/${page}`] = [...assets]
            }
          }
          const publishedDocsApi = JSON.stringify(ENV.VITE_BACKEND_API_URL ?? "")
            .replace(/</g, "\\u003c")
          const preloadPage = `<script>(() => {
            const pages = ${JSON.stringify(pageAssets)}
            let path = location.pathname.replace(/\\/$/, "") || "/"
            if (path === "/load-test") path = "/"
            const publishedDoc = /^\\/view\\/([^/]+)(?:\\/([^/]+))?$/.exec(path)
            if (publishedDoc) {
              path = "/view/_id/_version"
              document.documentElement.setAttribute("data-workbench-document", "")
              document.title = "API Request • 接口文档"
              try {
                if (new URLSearchParams(location.search).get("article") === "1") return
                const api = globalThis.import_meta_env?.VITE_BACKEND_API_URL ?? ${publishedDocsApi}
                const slug = encodeURIComponent(decodeURIComponent(publishedDoc[1]))
                const version = encodeURIComponent(decodeURIComponent(publishedDoc[2] || "latest"))
                const base = new URL(api.replace(/\\/$/, "") + "/published-docs/" + slug + "/" + version, location.href).href
                const preload = suffix => {
                  const url = base + suffix
                  const response = fetch(url)
                  response.catch(() => {})
                  return { url, response }
                }
                const sections = new URLSearchParams(location.search).getAll("section")
                window.__WORKBENCH_PUBLISHED_DOCUMENT__ = {
                  outline: preload("/outline"),
                  section: sections.length === 1 && sections[0]
                    ? preload("/sections/" + encodeURIComponent(sections[0])) : undefined,
                }
              } catch {}
            }
            for (const file of pages[path] || pages["/_"] || []) {
              const link = document.createElement("link")
              link.rel = "modulepreload"
              link.href = "/" + file
              link.crossOrigin = ""
              document.head.append(link)
            }
          })()</script>`

          const tabWorker = Object.keys(context.bundle ?? {}).find((file) =>
            /^assets\/workspace-tabs-restore\.worker-[\w-]+\.js$/.test(file)
          )
          const restoreTabs = tabWorker
            ? `<script>(() => {
                try {
                  const path = location.pathname
                  const page = path.endsWith("/") ? path.slice(0, -1) : path
                  if (page && page !== "/load-test" && page !== "/oauth" &&
                      !(page === "/automation" && new URLSearchParams(location.search).has("run"))) return
                  if (typeof Worker !== "function" || typeof indexedDB === "undefined") return
                  window.__WORKBENCH_TAB_DATABASE__ = new Promise((resolve) => {
                    const request = indexedDB.open("apirequest-workspace-tabs")
                    request.onupgradeneeded = () => {
                      if (!request.result.objectStoreNames.contains("tabs")) request.result.createObjectStore("tabs")
                    }
                    request.onsuccess = () => {
                      request.result.onversionchange = () => request.result.close()
                      resolve(request.result)
                    }
                    request.onerror = () => resolve()
                  })
                  const worker = new Worker(${JSON.stringify("/" + tabWorker)}, { type: "module" })
                  performance.mark("workbench-tabs-worker-start")
                  window.__WORKBENCH_TAB_RESTORE__ = new Promise((resolve) => {
                    const finish = (result) => {
                      worker.terminate()
                      performance.mark("workbench-tabs-worker-end")
                      resolve(result)
                    }
                    worker.onmessage = (event) => finish(event.data)
                    worker.onerror = worker.onmessageerror = () => finish()
                    worker.postMessage({
                      tab: page === "/automation" ? new URLSearchParams(location.search).get("run") : undefined,
                      page: page === "/automation" ? undefined : "request",
                    })
                  })
                } catch {}
              })()</script>`
            : ""

          html = html.replace(/<link[^>]*rel="preload"[^>]*as="font"[^>]*>/g, "")
          return html
            .replace(/<html\b/i, "$& data-workbench-web")
            .replace("</head>", () => entry ? `<meta name="apirequest-build" content="${entry}"></head>` : "</head>")
            .replace(/<link rel="stylesheet"([^>]*href="[^"]*\/assets\/[^"]+\.css"[^>]*)>/g, (link, attributes) =>
              `<link rel="stylesheet"${attributes} data-workbench-styles media="print" onload="this.media='all'"><noscript>${link}</noscript>`)
            .replace("</head>", () => `${preloadPage}${restoreTabs}<style id="workbench-startup-css">${navCSS}\n${startupCSS}</style></head>`)
            .replace('<div id="app"></div>', () => `<div id="app" inert></div>\n${startup}`)
        },
      },
      async writeBundle(options) {
        if (nativeBuild || !options.dir) return
        const html = await readFile(path.join(options.dir, "index.html"), "utf8")
        const entry = html.match(/<meta name="apirequest-build" content="([^"]+)">/)?.[1]
        if (!entry) throw new Error("Workbench build entry is missing")
        await writeFile(path.join(options.dir, "frontend-version.json"), JSON.stringify({ entry }))
      },
    },
    {
      name: "workbench-static-compression",
      apply: "build",
      async writeBundle(options) {
        if (nativeBuild || !options.dir) return
        const directory = path.resolve(options.dir, "assets")
        const files = (await readdir(directory)).filter((file) => /\.(?:js|css|wasm)$/.test(file))
        const br = promisify(brotliCompress)
        const gz = promisify(gzip)
        for (const file of files) {
          const filename = path.join(directory, file)
          const data = await readFile(filename)
          if (data.length < 4096) continue
          const [brotli, gzipData] = await Promise.all([
            br(data, { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } }),
            gz(data, { level: 6 }),
          ])
          await Promise.all([
            writeFile(filename + ".br", brotli),
            writeFile(filename + ".gz", gzipData),
          ])
        }
      },
    },
    Unfonts({
      fontsource: {
        preload: false,
        families: [
          {
            name: "Inter Variable",
            variables: ["variable-full"],
          },
          {
            name: "Material Symbols Rounded Variable",
            variables: ["variable-full"],
          },
          {
            name: "Roboto Mono Variable",
            variables: ["variable-full"],
          },
        ],
      },
    }),
    process.env.HOPP_ALLOW_RUNTIME_ENV
      ? ImportMetaEnv.vite({
          example: "../../.env.example",
          env: "../../.env",
        })
      : [],
  ],
})
