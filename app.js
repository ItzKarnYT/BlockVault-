"use strict";

(() => {
    // =============================================
    // BLOCKVAULT APP
    // Uses Supabase settings from config.js
    // =============================================

    const CONFIG = window.BLOCKVAULT_CONFIG || {};

    const BUCKET = CONFIG.storageBucket || "blockvault";
    const PACK_LIMIT = 50 * 1024 * 1024;
    const IMAGE_LIMIT = 5 * 1024 * 1024;
    const MAX_SCREENSHOTS = 10;
    const PAGE_SIZE = 9;
    const COMMENT_PAGE_SIZE = 10;

    const $ = id => document.getElementById(id);

    const PAGE_IDS = [
        "homePage",
        "detailPage",
        "adminLoginPage",
        "adminDashboard",
        "uploadPage",
        "errorPage"
    ];

    let db = null;
    let isOwner = false;
    let routeToken = 0;

    let modsCache = null;
    let modsCacheTime = 0;

    let homeMods = [];
    let adminMods = [];
    let currentMod = null;
    let currentGallery = [];

    let currentCategory = "all";
    let searchTerm = "";
    let displayLimit = PAGE_SIZE;

    let commentOffset = 0;
    let commentTotal = 0;

    let quillEditor = null;
    let wizard = null;
    let deleteResolver = null;
    let toastTimer = null;

    // =============================================
    // BASIC HELPERS
    // =============================================

    function showPage(pageId) {
        PAGE_IDS.forEach(id => {
            const page = $(id);
            if (page) page.hidden = id !== pageId;
        });
    }

    function setAdminNavigation() {
        if ($("adminNavigation")) {
            $("adminNavigation").hidden = !isOwner;
        }

        if ($("mobileAdminLink")) {
            $("mobileAdminLink").hidden = !isOwner;
        }
    }

    function notify(message, type = "info") {
        const container = $("toastContainer");
        if (!container) return;

        const toast = document.createElement("div");
        toast.className = `toast ${type}`;

        const icon = document.createElement("i");
        icon.className =
            type === "success"
                ? "fa-solid fa-circle-check"
                : type === "error"
                    ? "fa-solid fa-circle-exclamation"
                    : "fa-solid fa-circle-info";

        const text = document.createElement("span");
        text.textContent = message;

        toast.append(icon, text);
        container.appendChild(toast);

        window.setTimeout(() => {
            toast.remove();
        }, 4500);
    }

    function showErrorPage(title, message, code = "404") {
        showPage("errorPage");

        if ($("errorCode")) $("errorCode").textContent = code;
        if ($("errorTitle")) $("errorTitle").textContent = title;
        if ($("errorMessage")) $("errorMessage").textContent = message;

        document.title = `${title} — BLOCKVAULT`;
    }

    function formatDate(value) {
        if (!value) return "Unknown";

        const date = new Date(value);

        if (Number.isNaN(date.getTime())) return "Unknown";

        return date.toLocaleDateString("en-GB", {
            day: "numeric",
            month: "short",
            year: "numeric"
        });
    }

    function formatBytes(bytes) {
        const size = Number(bytes) || 0;

        if (size >= 1024 * 1024) {
            return `${(size / 1024 / 1024).toFixed(2)} MB`;
        }

        if (size >= 1024) {
            return `${(size / 1024).toFixed(1)} KB`;
        }

        return `${size} bytes`;
    }

    function categoryName(category) {
        return category === "addon"
            ? "MCPE Addon"
            : "Resource / Texture Pack";
    }

    function categoryBadgeText(category) {
        return category === "addon"
            ? "MCPE ADDON"
            : "RESOURCE / TEXTURE PACK";
    }

    function cleanDescription(html) {
        if (!window.DOMPurify) return "";

        return window.DOMPurify.sanitize(String(html || ""), {
            ALLOWED_TAGS: [
                "p", "br", "strong", "b", "em", "i", "u", "s",
                "h1", "h2", "h3", "ol", "ul", "li",
                "blockquote", "a", "pre", "code", "span"
            ],
            ALLOWED_ATTR: ["href", "title"],
            ALLOW_DATA_ATTR: false
        });
    }

    function descriptionText(html) {
        const box = document.createElement("div");
        box.innerHTML = cleanDescription(html);
        return (box.textContent || "").replace(/\s+/g, " ").trim();
    }

    function publicFileURL(path, downloadName = null) {
        if (!db || !path) return "";

        const options = downloadName
            ? { download: downloadName }
            : {};

        const result = db.storage
            .from(BUCKET)
            .getPublicUrl(path, options);

        return result?.data?.publicUrl || "";
    }

    function newID() {
        if (window.crypto && typeof window.crypto.randomUUID === "function") {
            return window.crypto.randomUUID();
        }

        return (
            Date.now().toString(36) +
            "-" +
            Math.random().toString(36).slice(2) +
            "-" +
            Math.random().toString(36).slice(2)
        );
    }

    function parseYouTubeID(value) {
        const raw = String(value || "").trim();
        if (!raw) return null;

        try {
            const url = new URL(raw);

            if (url.protocol !== "https:" && url.protocol !== "http:") {
                return null;
            }

            const host = url.hostname.toLowerCase().replace(/^www\./, "");
            let id = null;

            if (host === "youtu.be") {
                id = url.pathname.split("/").filter(Boolean)[0];
            } else if (
                host === "youtube.com" ||
                host === "m.youtube.com" ||
                host === "youtube-nocookie.com"
            ) {
                if (url.pathname === "/watch") {
                    id = url.searchParams.get("v");
                } else {
                    const parts = url.pathname.split("/").filter(Boolean);

                    if (
                        ["embed", "shorts", "live"].includes(parts[0]) &&
                        parts[1]
                    ) {
                        id = parts[1];
                    }
                }
            }

            return /^[A-Za-z0-9_-]{11}$/.test(id || "")
                ? id
                : null;
        } catch {
            return null;
        }
    }

    function readRoute() {
        let value = window.location.hash
            ? window.location.hash.slice(1)
            : "/";

        if (!value) value = "/";
        if (!value.startsWith("/")) value = `/${value}`;

        if (value === "/") {
            return { type: "home", category: "all" };
        }

        if (value === "/category/addon") {
            return { type: "home", category: "addon" };
        }

        if (value === "/category/resource") {
            return { type: "home", category: "resource" };
        }

        if (value === "/admin") {
            return { type: "admin" };
        }

        if (value === "/admin/new") {
            return { type: "upload", id: null };
        }

        const editMatch = value.match(
            /^\/admin\/edit\/([0-9a-f-]{36})$/i
        );

        if (editMatch) {
            return { type: "upload", id: editMatch[1] };
        }

        const packMatch = value.match(
            /^\/pack\/([0-9a-f-]{36})$/i
        );

        if (packMatch) {
            return { type: "detail", id: packMatch[1] };
        }

        return { type: "notfound" };
    }

    function navigate(path) {
        const target = path.startsWith("#")
            ? path
            : `#${path.startsWith("/") ? path : `/${path}`}`;

        if (window.location.hash === target) {
            route();
        } else {
            window.location.hash = target;
        }
    }

    function updateNavigation(routeInfo) {
        document.querySelectorAll(".nav-link").forEach(link => {
            const item = link.dataset.nav;
            const active =
                (item === "home" &&
                    routeInfo.type === "home" &&
                    routeInfo.category === "all") ||
                (item === "addon" &&
                    routeInfo.type === "home" &&
                    routeInfo.category === "addon") ||
                (item === "resource" &&
                    routeInfo.type === "home" &&
                    routeInfo.category === "resource");

            link.classList.toggle("active", active);
        });
    }

    // =============================================
    // ADMIN AUTHORIZATION
    // =============================================

    async function refreshOwnerStatus() {
        if (!db) return false;

        try {
            const { data, error } = await db.rpc("is_admin");

            isOwner = !error && data === true;
        } catch {
            isOwner = false;
        }

        setAdminNavigation();
        return isOwner;
    }

    function showLoginError(message) {
        const box = $("loginError");
        if (!box) return;

        box.textContent = message;
        box.hidden = !message;
    }

    async function handleLogin(event) {
        event.preventDefault();

        if (!db) {
            showLoginError("Supabase connection is not ready.");
            return;
        }

        const button = $("loginButton");
        const email = $("adminEmail")?.value.trim();
        const password = $("adminPassword")?.value || "";

        if (!email || !password) {
            showLoginError("Enter your email and password.");
            return;
        }

        if (button) {
            button.disabled = true;
            button.innerHTML =
                '<i class="fa-solid fa-spinner fa-spin"></i> Signing in...';
        }

        showLoginError("");

        try {
            const { error } = await db.auth.signInWithPassword({
                email,
                password
            });

            if (error) {
                throw new Error("Email or password was not accepted.");
            }

            const owner = await refreshOwnerStatus();

            if (!owner) {
                await db.auth.signOut();
                throw new Error(
                    "This account is not authorized as the site owner."
                );
            }

            notify("Welcome back, Owner!", "success");
            navigate("#/admin");
        } catch (error) {
            showLoginError(error.message || "Login failed.");
        } finally {
            if (button) {
                button.disabled = false;
                button.innerHTML =
                    '<i class="fa-solid fa-right-to-bracket"></i> Sign In';
            }
        }
    }

    async function logout() {
        if (!db) return;

        const { error } = await db.auth.signOut();

        if (error) {
            notify(error.message, "error");
            return;
        }

        isOwner = false;
        setAdminNavigation();

        notify("You have signed out.", "success");
        navigate("#/");
    }

    // =============================================
    // DATABASE: ADDONS
    // =============================================

    async function fetchMods(force = false) {
        const cacheIsFresh =
            modsCache &&
            Date.now() - modsCacheTime < 30000;

        if (!force && cacheIsFresh) {
            return modsCache;
        }

        const records = [];
        const batchSize = 500;
        let start = 0;

        while (true) {
            const { data, error } = await db
                .from("mods")
                .select("*")
                .order("created_at", { ascending: false })
                .range(start, start + batchSize - 1);

            if (error) throw error;

            records.push(...(data || []));

            if (!data || data.length < batchSize) break;

            start += batchSize;
        }

        modsCache = records;
        modsCacheTime = Date.now();

        return records;
    }

    function makeModCard(mod) {
        const template = $("modCardTemplate");

        if (!template) return document.createDocumentFragment();

        const fragment = template.content.cloneNode(true);
        const card = fragment.querySelector(".mod-card");

        const href = `#/pack/${mod.id}`;
        const image = fragment.querySelector(".mod-thumbnail");
        const imageLink = fragment.querySelector(".card-image-link");
        const downloadLink = fragment.querySelector(".card-download");
        const badge = fragment.querySelector(".category-badge");

        imageLink.href = href;
        downloadLink.href = href;

        image.src = publicFileURL(mod.cover_path);
        image.alt = `${mod.title || "Minecraft pack"} cover`;
        image.onerror = () => {
            image.removeAttribute("src");
        };

        badge.textContent = categoryBadgeText(mod.category);
        badge.classList.toggle(
            "resource",
            mod.category === "resource"
        );

        fragment.querySelector(".date-text").textContent =
            formatDate(mod.created_at);

        fragment.querySelector(".size-text").textContent =
            formatBytes(mod.file_size);

        fragment.querySelector(".mod-title").textContent =
            mod.title || "Untitled pack";

        const preview = descriptionText(mod.description);
        fragment.querySelector(".mod-description").textContent =
            preview.length > 150
                ? `${preview.slice(0, 150)}…`
                : preview || "Open this pack to view its details.";

        card.dataset.modId = mod.id;

        return fragment;
    }

    function updateHomeCounts(mods) {
        const addons = mods.filter(mod => mod.category === "addon").length;
        const resources = mods.filter(
            mod => mod.category === "resource"
        ).length;

        if ($("totalAddons")) $("totalAddons").textContent = addons;
        if ($("totalResources")) {
            $("totalResources").textContent = resources;
        }
        if ($("totalPacks")) $("totalPacks").textContent = mods.length;

        if ($("allCount")) $("allCount").textContent = mods.length;
        if ($("addonCount")) $("addonCount").textContent = addons;
        if ($("resourceCount")) {
            $("resourceCount").textContent = resources;
        }
    }

    function renderHomeGrid() {
        const grid = $("modsGrid");
        if (!grid) return;

        document.querySelectorAll(".category-btn").forEach(button => {
            const active =
                button.dataset.category === currentCategory;

            button.classList.toggle("active", active);
            button.setAttribute("aria-pressed", String(active));
        });

        const query = searchTerm.toLowerCase().trim();

        let filtered = homeMods.filter(mod => {
            const correctCategory =
                currentCategory === "all" ||
                mod.category === currentCategory;

            const searchable = [
                mod.title || "",
                categoryName(mod.category),
                descriptionText(mod.description)
            ]
                .join(" ")
                .toLowerCase();

            return correctCategory && searchable.includes(query);
        });

        const sortValue = $("sortSelect")?.value || "newest";

        if (sortValue === "oldest") {
            filtered.sort(
                (a, b) =>
                    new Date(a.created_at) - new Date(b.created_at)
            );
        } else if (sortValue === "az") {
            filtered.sort((a, b) =>
                String(a.title).localeCompare(String(b.title))
            );
        } else if (sortValue === "za") {
            filtered.sort((a, b) =>
                String(b.title).localeCompare(String(a.title))
            );
        } else if (sortValue === "smallest") {
            filtered.sort(
                (a, b) => Number(a.file_size) - Number(b.file_size)
            );
        } else if (sortValue === "largest") {
            filtered.sort(
                (a, b) => Number(b.file_size) - Number(a.file_size)
            );
        } else {
            filtered.sort(
                (a, b) =>
                    new Date(b.created_at) - new Date(a.created_at)
            );
        }

        grid.replaceChildren();

        const visible = filtered.slice(0, displayLimit);

        visible.forEach(mod => {
            grid.appendChild(makeModCard(mod));
        });

        if ($("contentLoading")) $("contentLoading").hidden = true;

        const empty = $("emptyState");

        if (empty) {
            empty.hidden = filtered.length !== 0;

            if (filtered.length === 0) {
                const hasSearch = Boolean(query);

                $("emptyTitle").textContent = hasSearch
                    ? "No matching packs"
                    : "No packs published yet";

                $("emptyMessage").textContent = hasSearch
                    ? "Try another search term or category."
                    : "Published addons and resource packs will appear here.";
            }
        }

        if ($("resultCount")) {
            $("resultCount").textContent =
                `${filtered.length} pack${filtered.length === 1 ? "" : "s"} found`;
        }

        if ($("loadMoreButton")) {
            $("loadMoreButton").hidden =
                filtered.length <= displayLimit;
        }

        updateHomeCounts(homeMods);
    }

    async function renderHome(category, token) {
        showPage("homePage");

        currentCategory = category;
        displayLimit = PAGE_SIZE;

        document.title =
            "BLOCKVAULT — MCPE Addons & Texture Packs";

        if ($("contentLoading")) $("contentLoading").hidden = false;
        if ($("emptyState")) $("emptyState").hidden = true;
        if ($("modsGrid")) $("modsGrid").replaceChildren();

        try {
            homeMods = await fetchMods();

            if (token !== routeToken) return;

            renderHomeGrid();
        } catch (error) {
            if (token !== routeToken) return;

            showErrorPage(
                "Could not load packs",
                error.message || "Please check your Supabase setup.",
                "500"
            );
        }
    }

    // =============================================
    // COMMENTS
    // =============================================

    function makeCommentCard(comment) {
        const template = $("commentTemplate");
        const fragment = template.content.cloneNode(true);

        const avatar = fragment.querySelector(".comment-avatar");
        const author = fragment.querySelector(".comment-author");
        const date = fragment.querySelector(".comment-date");
        const text = fragment.querySelector(".comment-text");
        const deleteButton = fragment.querySelector(".delete-comment");

        avatar.textContent =
            String(comment.gamer_name || "?").trim().charAt(0).toUpperCase();

        author.textContent = comment.gamer_name || "Player";
        date.textContent = formatDate(comment.created_at);
        text.textContent = comment.message || "";

        deleteButton.hidden = !isOwner;
        deleteButton.dataset.commentId = comment.id;
        deleteButton.addEventListener("click", async () => {
            await deleteComment(comment.id);
        });

        return fragment;
    }

    async function loadComments(reset = false, token = routeToken) {
        if (!db || !currentMod) return;

        const modId = currentMod.id;
        const list = $("commentsList");

        if (!list) return;

        if (reset) {
            commentOffset = 0;
            commentTotal = 0;
            list.replaceChildren();

            const loading = document.createElement("p");
            loading.className = "panel-description";
            loading.textContent = "Loading comments...";
            list.appendChild(loading);
        }

        const start = reset ? 0 : commentOffset;

        try {
            const { data, error, count } = await db
                .from("comments")
                .select("*", { count: "exact" })
                .eq("mod_id", modId)
                .order("created_at", { ascending: false })
                .range(start, start + COMMENT_PAGE_SIZE - 1);

            if (error) throw error;

            if (
                token !== routeToken ||
                !currentMod ||
                currentMod.id !== modId
            ) {
                return;
            }

            if (reset) list.replaceChildren();

            commentTotal = count ?? commentTotal;
            commentOffset = start + (data?.length || 0);

            if (!data || data.length === 0) {
                if (start === 0) {
                    const empty = document.createElement("p");
                    empty.className = "panel-description";
                    empty.textContent =
                        "No comments yet. Be the first to share feedback!";
                    list.appendChild(empty);
                }
            } else {
                data.forEach(comment => {
                    list.appendChild(makeCommentCard(comment));
                });
            }

            if ($("commentCount")) {
                $("commentCount").textContent =
                    commentTotal ? `(${commentTotal})` : "";
            }

            if ($("loadMoreComments")) {
                $("loadMoreComments").hidden =
                    commentOffset >= commentTotal;
            }
        } catch (error) {
            if (token !== routeToken) return;

            list.replaceChildren();

            const message = document.createElement("p");
            message.className = "panel-description";
            message.textContent =
                error.message || "Could not load comments.";

            list.appendChild(message);
        }
    }

    async function submitComment(event) {
        event.preventDefault();

        if (!db || !currentMod) {
            notify("Open a pack before posting a comment.", "error");
            return;
        }

        const nameInput = $("commentName");
        const messageInput = $("commentMessage");
        const submitButton = $("submitComment");

        const gamerName = nameInput.value.trim();
        const message = messageInput.value.trim();

        if (gamerName.length < 2 || gamerName.length > 40) {
            notify("Gamertag must be 2–40 characters.", "error");
            return;
        }

        if (message.length < 2 || message.length > 1500) {
            notify("Comment must be 2–1500 characters.", "error");
            return;
        }

        submitButton.disabled = true;
        submitButton.innerHTML =
            '<i class="fa-solid fa-spinner fa-spin"></i> Posting...';

        try {
            const { error } = await db.from("comments").insert({
                mod_id: currentMod.id,
                gamer_name: gamerName,
                message
            });

            if (error) throw error;

            $("commentForm").reset();

            if ($("commentCharacters")) {
                $("commentCharacters").textContent = "0";
            }

            notify("Your feedback was posted.", "success");
            await loadComments(true, routeToken);
        } catch (error) {
            notify(error.message || "Could not post comment.", "error");
        } finally {
            submitButton.disabled = false;
            submitButton.innerHTML =
                '<i class="fa-solid fa-paper-plane"></i> Post Comment';
        }
    }

    async function deleteComment(commentId) {
        if (!isOwner) {
            notify("Only the site owner can delete comments.", "error");
            return;
        }

        const accepted = await askDelete(
            "Delete this comment permanently?"
        );

        if (!accepted) return;

        const { error } = await db
            .from("comments")
            .delete()
            .eq("id", commentId);

        if (error) {
            notify(error.message, "error");
            return;
        }

        notify("Comment deleted.", "success");
        await loadComments(true, routeToken);
    }

    // =============================================
    // DETAIL PAGE
    // =============================================

    function setupDetailTabs() {
        document.querySelectorAll(".detail-tab").forEach(button => {
            button.onclick = () => {
                const target = $(button.dataset.target);

                if (!target || target.hidden) return;

                document.querySelectorAll(".detail-tab").forEach(tab => {
                    tab.classList.toggle("active", tab === button);
                });

                target.scrollIntoView({
                    behavior: "smooth",
                    block: "start"
                });
            };
        });
    }

    async function renderRelatedPacks(mod, token) {
        const section = $("relatedSection");
        const grid = $("relatedGrid");

        if (!section || !grid) return;

        try {
            const mods = await fetchMods();
            if (token !== routeToken) return;

            const related = mods
                .filter(item => item.id !== mod.id)
                .slice(0, 3);

            grid.replaceChildren();

            related.forEach(item => {
                grid.appendChild(makeModCard(item));
            });

            section.hidden = related.length === 0;
        } catch {
            section.hidden = true;
        }
    }

    async function renderDetail(id, token) {
        showPage("detailPage");

        currentMod = null;
        currentGallery = [];

        document.title = "Loading pack — BLOCKVAULT";

        try {
            const { data: mod, error } = await db
                .from("mods")
                .select("*")
                .eq("id", id)
                .maybeSingle();

            if (token !== routeToken) return;

            if (error) throw error;

            if (!mod) {
                showErrorPage(
                    "Pack not found",
                    "This pack may have been removed.",
                    "404"
                );
                return;
            }

            currentMod = mod;

            document.title = `${mod.title} — BLOCKVAULT`;

            $("detailCover").src = publicFileURL(mod.cover_path);
            $("detailCover").alt = `${mod.title} cover`;
            $("detailCover").onerror = event => {
                event.currentTarget.removeAttribute("src");
            };

            const badge = $("detailCategory");
            badge.textContent = categoryBadgeText(mod.category);
            badge.classList.toggle(
                "resource",
                mod.category === "resource"
            );

            $("detailTitle").textContent = mod.title;
            $("detailDate").textContent = formatDate(mod.created_at);
            $("breadcrumbTitle").textContent = mod.title;

            const categoryLink = $("breadcrumbCategory");
            categoryLink.textContent = categoryName(mod.category);
            categoryLink.href =
                mod.category === "addon"
                    ? "#/category/addon"
                    : "#/category/resource";

            $("detailDescription").innerHTML =
                cleanDescription(mod.description);

            $("detailFileName").textContent =
                mod.file_name || "Download file";

            $("detailFileSize").textContent =
                formatBytes(mod.file_size);

            $("infoCategory").textContent =
                categoryName(mod.category);

            $("infoFileSize").textContent =
                formatBytes(mod.file_size);

            $("infoPublished").textContent =
                formatDate(mod.created_at);

            $("infoUpdated").textContent =
                formatDate(mod.updated_at);

            const extension =
                String(mod.file_name || "")
                    .split(".")
                    .pop()
                    .toUpperCase();

            $("infoFileType").textContent = extension || "FILE";

            const downloadLink = $("downloadButton");
            downloadLink.href = publicFileURL(
                mod.file_path,
                mod.file_name
            );
            downloadLink.download = mod.file_name || "";
            downloadLink.rel = "noopener";

            // YouTube showcase
            const videoId = parseYouTubeID(
                mod.youtube_id
                    ? `https://youtu.be/${mod.youtube_id}`
                    : ""
            );

            $("videoSection").hidden = !videoId;
            $("videoTab").hidden = !videoId;

            const videoContainer = $("videoContainer");
            videoContainer.replaceChildren();

            if (videoId) {
                const frame = document.createElement("iframe");
                frame.src =
                    `https://www.youtube-nocookie.com/embed/${videoId}`;
                frame.title = `${mod.title} video showcase`;
                frame.loading = "lazy";
                frame.allow =
                    "accelerometer; autoplay; encrypted-media; gyroscope; picture-in-picture; web-share";
                frame.referrerPolicy =
                    "strict-origin-when-cross-origin";
                frame.allowFullscreen = true;

                videoContainer.appendChild(frame);
            }

            // Screenshot gallery
            const screenshots = Array.isArray(mod.screenshots)
                ? mod.screenshots
                : [];

            currentGallery = screenshots.map(path => ({
                path,
                url: publicFileURL(path)
            }));

            const gallery = $("screenshotGallery");
            gallery.replaceChildren();

            currentGallery.forEach((item, index) => {
                const link = document.createElement("a");
                link.href = item.url;
                link.setAttribute("aria-label", `View screenshot ${index + 1}`);

                const image = document.createElement("img");
                image.src = item.url;
                image.alt = `${mod.title} screenshot ${index + 1}`;
                image.loading = "lazy";

                link.appendChild(image);

                link.addEventListener("click", event => {
                    event.preventDefault();
                    openImageViewer(index);
                });

                gallery.appendChild(link);
            });

            $("gallerySection").hidden = currentGallery.length === 0;
            $("galleryTab").hidden = currentGallery.length === 0;
            $("galleryCount").textContent =
                currentGallery.length
                    ? `(${currentGallery.length})`
                    : "";

            document.querySelectorAll(".detail-tab").forEach(tab => {
                tab.classList.toggle(
                    "active",
                    tab.dataset.target === "descriptionSection"
                );
            });

            setupDetailTabs();

            // Reset and load comments
            $("commentsList").replaceChildren();
            $("commentForm").onsubmit = submitComment;

            if ($("commentCharacters")) {
                $("commentCharacters").textContent = "0";
            }

            await loadComments(true, token);
            await renderRelatedPacks(mod, token);
        } catch (error) {
            if (token !== routeToken) return;

            showErrorPage(
                "Could not load this pack",
                error.message || "Please try again later.",
                "500"
            );
        }
    }

    // =============================================
    // SCREENSHOT VIEWER
    // =============================================

    let viewerIndex = 0;

    function updateViewer() {
        if (!currentGallery.length) return;

        viewerIndex =
            (viewerIndex + currentGallery.length) %
            currentGallery.length;

        $("viewerImage").src = currentGallery[viewerIndex].url;
        $("imageCounter").textContent =
            `${viewerIndex + 1} / ${currentGallery.length}`;
    }

    function openImageViewer(index) {
        if (!currentGallery.length) return;

        viewerIndex = index;
        updateViewer();

        const dialog = $("imageViewer");

        if (dialog && typeof dialog.showModal === "function") {
            dialog.showModal();
        } else {
            window.open(
                currentGallery[index].url,
                "_blank",
                "noopener"
            );
        }
    }

    // =============================================
    // ADMIN DASHBOARD
    // =============================================

    function renderAdminPosts() {
        const list = $("adminPostsList");
        const empty = $("adminEmptyState");
        if (!list) return;

        const query = $("adminSearch")?.value
            .toLowerCase()
            .trim() || "";

        const filtered = adminMods.filter(mod =>
            `${mod.title} ${categoryName(mod.category)}`
                .toLowerCase()
                .includes(query)
        );

        list.replaceChildren();

        filtered.forEach(mod => {
            const fragment =
                $("adminPostTemplate").content.cloneNode(true);

            const image = fragment.querySelector(".admin-post-image");
            image.src = publicFileURL(mod.cover_path);
            image.alt = `${mod.title} cover`;
            image.onerror = () => image.removeAttribute("src");

            fragment.querySelector(".admin-post-title").textContent =
                mod.title;

            const category =
                fragment.querySelector(".admin-post-category");

            category.textContent = categoryName(mod.category);

            fragment.querySelector(".admin-post-date").textContent =
                `Published ${formatDate(mod.created_at)} · ${formatBytes(mod.file_size)}`;

            const view = fragment.querySelector(".admin-view");
            view.href = `#/pack/${mod.id}`;

            fragment.querySelector(".admin-edit").onclick = () => {
                navigate(`#/admin/edit/${mod.id}`);
            };

            fragment.querySelector(".admin-delete").onclick = () => {
                deleteMod(mod);
            };

            list.appendChild(fragment);
        });

        if (empty) {
            empty.hidden = filtered.length !== 0;

            const heading = empty.querySelector("h3");
            const paragraph = empty.querySelector("p");

            if (heading) {
                heading.textContent =
                    adminMods.length && query
                        ? "No matching posts"
                        : "No Posts Yet";
            }

            if (paragraph) {
                paragraph.textContent =
                    adminMods.length && query
                        ? "Try a different search."
                        : "Upload your first addon or resource pack.";
            }
        }
    }

    async function renderAdminDashboard(token) {
        showPage("adminDashboard");
        document.title = "Admin Dashboard — BLOCKVAULT";

        if ($("adminPostsList")) {
            $("adminPostsList").textContent = "Loading posts...";
        }

        try {
            adminMods = await fetchMods(true);

            if (token !== routeToken) return;

            $("adminTotalPosts").textContent = adminMods.length;
            $("adminAddonCount").textContent =
                adminMods.filter(mod => mod.category === "addon").length;
            $("adminResourceCount").textContent =
                adminMods.filter(mod => mod.category === "resource").length;

            try {
                const { count } = await db
                    .from("comments")
                    .select("id", { count: "exact", head: true });

                $("adminCommentCount").textContent = count ?? 0;
            } catch {
                $("adminCommentCount").textContent = "—";
            }

            renderAdminPosts();
        } catch (error) {
            showErrorPage(
                "Could not load dashboard",
                error.message || "Check your database permissions.",
                "500"
            );
        }
    }

    async function renderAdmin(token) {
        const owner = await refreshOwnerStatus();

        if (token !== routeToken) return;

        if (!owner) {
            showPage("adminLoginPage");
            document.title = "Owner Login — BLOCKVAULT";
            showLoginError("");
            return;
        }

        await renderAdminDashboard(token);
    }

    async function deleteMod(mod) {
        if (!isOwner) {
            notify("Only the site owner can delete packs.", "error");
            return;
        }

        const accepted = await askDelete(
            `Delete "${mod.title}" and its comments?`
        );

        if (!accepted) return;

        try {
            const { data, error } = await db
                .from("mods")
                .delete()
                .eq("id", mod.id)
                .select("id")
                .single();

            if (error) throw error;
            if (!data) throw new Error("The post was not deleted.");

            const paths = [
                mod.file_path,
                mod.cover_path,
                ...(Array.isArray(mod.screenshots)
                    ? mod.screenshots
                    : [])
            ].filter(Boolean);

            let storageWarning = "";

            if (paths.length) {
                const { error: storageError } = await db.storage
                    .from(BUCKET)
                    .remove([...new Set(paths)]);

                if (storageError) {
                    storageWarning =
                        " The post is deleted, but some storage files may need cleanup.";
                }
            }

            modsCache = null;

            notify(`Post deleted.${storageWarning}`, "success");
            navigate("#/admin");
        } catch (error) {
            notify(error.message || "Could not delete the post.", "error");
        }
    }

    // =============================================
    // DELETE CONFIRMATION DIALOG
    // =============================================

    function askDelete(message) {
        const dialog = $("deleteDialog");

        if (!dialog || typeof dialog.showModal !== "function") {
            return Promise.resolve(
                window.confirm(message)
            );
        }

        $("deleteMessage").textContent = message;

        return new Promise(resolve => {
            deleteResolver = resolve;
            dialog.showModal();
        });
    }

    function resolveDeleteDialog(answer) {
        const dialog = $("deleteDialog");

        if (dialog?.open) dialog.close();

        if (deleteResolver) {
            const resolve = deleteResolver;
            deleteResolver = null;
            resolve(answer);
        }
    }

    // =============================================
    // UPLOAD WIZARD
    // =============================================

    function validatePackFile(file) {
        if (!file) {
            throw new Error("Select an addon or pack file.");
        }

        if (!/\.(mcaddon|mcpack|zip)$/i.test(file.name)) {
            throw new Error(
                "Allowed files: .mcaddon, .mcpack and .zip"
            );
        }

        if (file.size <= 0 || file.size > PACK_LIMIT) {
            throw new Error("Pack file must be between 1 byte and 50 MB.");
        }

        if (file.name.length > 255) {
            throw new Error("The file name is too long.");
        }
    }

    function validateImageFile(file) {
        if (!file) {
            throw new Error("Select a PNG or JPG image.");
        }

        if (!/\.(png|jpe?g)$/i.test(file.name)) {
            throw new Error("Only PNG and JPG images are accepted.");
        }

        if (
            file.type &&
            !["image/png", "image/jpeg", "image/jpg"].includes(file.type)
        ) {
            throw new Error("The selected file is not a PNG or JPG image.");
        }

        if (file.size <= 0 || file.size > IMAGE_LIMIT) {
            throw new Error("Each image must be under 5 MB.");
        }
    }

    function selectedCategory() {
        return document.querySelector(
            'input[name="packCategory"]:checked'
        )?.value || "";
    }

    function showUploadError(message) {
        const box = $("uploadError");
        if (!box) return;

        box.textContent = message;
        box.hidden = !message;
    }

    function setUploadStatus(message, visible = true) {
        const box = $("cloudUploadStatus");
        if (!box) return;

        box.hidden = !visible;

        if ($("uploadStatusText")) {
            $("uploadStatusText").textContent = message;
        }
    }

    function revokeWizardPreviews() {
        if (!wizard) return;

        if (wizard.coverObjectURL) {
            URL.revokeObjectURL(wizard.coverObjectURL);
            wizard.coverObjectURL = null;
        }

        wizard.newScreenshots.forEach(item => {
            if (item.objectURL) URL.revokeObjectURL(item.objectURL);
        });
    }

    function cleanupWizard() {
        revokeWizardPreviews();
        wizard = null;

        if (quillEditor) {
            quillEditor.setText("");
        }
    }

    function renderSelectedModFile() {
        const selected = $("selectedModFile");
        const existingInfo = $("existingFileInfo");

        if (wizard?.modFile) {
            selected.hidden = false;
            $("selectedFileName").textContent = wizard.modFile.name;
            $("selectedFileSize").textContent =
                formatBytes(wizard.modFile.size);

            existingInfo.hidden = true;
        } else {
            selected.hidden = true;

            if (wizard?.existing) {
                existingInfo.hidden = false;
                existingInfo.textContent =
                    `Current file: ${wizard.existing.file_name} (${formatBytes(wizard.existing.file_size)}). Leave the file selector empty to keep it.`;
            } else {
                existingInfo.hidden = true;
            }
        }
    }

    function renderCoverPreview() {
        const container = $("coverPreviewContainer");
        const image = $("coverPreview");
        const removeButton = $("removeCover");

        if (!wizard) return;

        let src = "";

        if (wizard.coverObjectURL) {
            src = wizard.coverObjectURL;
        } else if (wizard.coverFile) {
            wizard.coverObjectURL =
                URL.createObjectURL(wizard.coverFile);
            src = wizard.coverObjectURL;
        } else if (wizard.existing?.cover_path) {
            src = publicFileURL(wizard.existing.cover_path);
        }

        if (!src) {
            container.hidden = true;
            return;
        }

        image.src = src;
        container.hidden = false;
        removeButton.hidden = !wizard.coverFile;
    }

    function renderScreenshotPreviews() {
        const container = $("screenshotPreviews");
        if (!container || !wizard) return;

        container.replaceChildren();

        const existingScreenshots =
            Array.isArray(wizard.existing?.screenshots)
                ? wizard.existing.screenshots
                : [];

        existingScreenshots.forEach(path => {
            if (wizard.removedScreenshots.has(path)) return;

            const wrapper = document.createElement("div");
            wrapper.className = "screenshot-preview";

            const image = document.createElement("img");
            image.src = publicFileURL(path);
            image.alt = "Existing screenshot";

            const remove = document.createElement("button");
            remove.type = "button";
            remove.setAttribute("aria-label", "Remove screenshot");
            remove.innerHTML = '<i class="fa-solid fa-xmark"></i>';

            remove.onclick = () => {
                wizard.removedScreenshots.add(path);
                renderScreenshotPreviews();
            };

            wrapper.append(image, remove);
            container.appendChild(wrapper);
        });

        wizard.newScreenshots.forEach((item, index) => {
            const wrapper = document.createElement("div");
            wrapper.className = "screenshot-preview";

            const image = document.createElement("img");
            image.src = item.objectURL;
            image.alt = item.file.name;

            const remove = document.createElement("button");
            remove.type = "button";
            remove.setAttribute("aria-label", "Remove screenshot");
            remove.innerHTML = '<i class="fa-solid fa-xmark"></i>';

            remove.onclick = () => {
                URL.revokeObjectURL(item.objectURL);
                wizard.newScreenshots.splice(index, 1);
                renderScreenshotPreviews();
            };

            wrapper.append(image, remove);
            container.appendChild(wrapper);
        });
    }

    function renderYouTubePreview() {
        const container = $("youtubePreview");
        if (!container) return;

        container.replaceChildren();

        const id = parseYouTubeID($("youtubeURL")?.value);

        if (!id) {
            container.hidden = true;
            return;
        }

        const frame = document.createElement("iframe");
        frame.src = `https://www.youtube-nocookie.com/embed/${id}`;
        frame.title = "YouTube video preview";
        frame.loading = "lazy";
        frame.allow =
            "accelerometer; encrypted-media; picture-in-picture; web-share";
        frame.referrerPolicy = "strict-origin-when-cross-origin";
        frame.allowFullscreen = true;

        container.appendChild(frame);
        container.hidden = false;
    }

    function setWizardStep(step) {
        if (!wizard) return;

        wizard.step = step;

        document.querySelectorAll(".upload-step").forEach(section => {
            section.hidden = Number(section.dataset.step) !== step;
        });

        document.querySelectorAll(
            ".step-indicators .step-indicator"
        ).forEach(indicator => {
            const number = Number(indicator.dataset.indicator);

            indicator.classList.toggle("active", number === step);
            indicator.classList.toggle("completed", number < step);
        });

        const percent = Math.round((step / 6) * 100);

        $("stepCounter").textContent = `Step ${step} of 6`;
        $("stepPercentage").textContent = `${percent}%`;
        $("stepProgress").style.width = `${percent}%`;

        $("previousStep").disabled = step === 1;
        $("nextStep").hidden = step === 6;
        $("publishButton").hidden = step !== 6;

        showUploadError("");
    }

    function validateWizardStep(step) {
        if (!wizard) {
            throw new Error("Upload form is not ready.");
        }

        if (step === 1) {
            if (wizard.modFile) {
                validatePackFile(wizard.modFile);
            } else if (!wizard.existing) {
                throw new Error("Please choose a mod file.");
            }
        }

        if (step === 2) {
            if (!["addon", "resource"].includes(selectedCategory())) {
                throw new Error("Please select a category.");
            }
        }

        if (step === 3) {
            if (wizard.coverFile) {
                validateImageFile(wizard.coverFile);
            } else if (!wizard.existing?.cover_path) {
                throw new Error("Please upload a cover image.");
            }
        }

        if (step === 4) {
            const title = $("packTitle").value.trim();

            if (title.length < 2 || title.length > 120) {
                throw new Error("Title must be 2–120 characters long.");
            }
        }

        if (step === 5) {
            const plain = quillEditor
                ? quillEditor.getText().trim()
                : "";

            if (plain.length < 10) {
                throw new Error(
                    "Please add a detailed description (at least 10 characters)."
                );
            }

            const html = cleanDescription(quillEditor.root.innerHTML);

            if (html.length > 100000) {
                throw new Error("The description is too long.");
            }
        }

        if (step === 6) {
            const keptExisting =
                (wizard.existing?.screenshots || [])
                    .filter(path => !wizard.removedScreenshots.has(path));

            const total =
                keptExisting.length + wizard.newScreenshots.length;

            if (total > MAX_SCREENSHOTS) {
                throw new Error("A maximum of 10 screenshots is allowed.");
            }

            wizard.newScreenshots.forEach(item => {
                validateImageFile(item.file);
            });

            const youtube = $("youtubeURL").value.trim();

            if (youtube && !parseYouTubeID(youtube)) {
                throw new Error("Enter a valid YouTube video URL.");
            }
        }
    }

    function setupDropZone(zoneId, inputId) {
        const zone = $(zoneId);
        const input = $(inputId);

        if (!zone || !input) return;

        zone.ondragover = event => {
            event.preventDefault();
            zone.classList.add("dragover");
        };

        zone.ondragleave = () => {
            zone.classList.remove("dragover");
        };

        zone.ondrop = event => {
            event.preventDefault();
            zone.classList.remove("dragover");

            const files = Array.from(event.dataTransfer?.files || []);

            if (!files.length) return;

            try {
                const transfer = new DataTransfer();

                (input.multiple ? files : files.slice(0, 1))
                    .forEach(file => transfer.items.add(file));

                input.files = transfer.files;
                input.dispatchEvent(
                    new Event("change", { bubbles: true })
                );
            } catch {
                notify(
                    "Please use the Choose File button on this device.",
                    "error"
                );
            }
        };
    }

    function initializeWizard(existing) {
        cleanupWizard();

        wizard = {
            step: 1,
            existing: existing || null,
            modFile: null,
            coverFile: null,
            coverObjectURL: null,
            newScreenshots: [],
            removedScreenshots: new Set(),
            busy: false
        };

        showPage("uploadPage");

        $("uploadHeading").textContent = existing
            ? "Edit Pack"
            : "Upload New Pack";

        $("uploadForm").reset();

        $("selectedModFile").hidden = true;
        $("existingFileInfo").hidden = true;
        $("coverPreviewContainer").hidden = true;
        $("uploadError").hidden = true;
        $("cloudUploadStatus").hidden = true;
        $("screenshotPreviews").replaceChildren();

        if (existing) {
            $("packTitle").value = existing.title || "";

            const radio = document.querySelector(
                `input[name="packCategory"][value="${existing.category}"]`
            );

            if (radio) radio.checked = true;

            $("youtubeURL").value = existing.youtube_id
                ? `https://youtu.be/${existing.youtube_id}`
                : "";
        }

        $("titleCharacters").textContent =
            String($("packTitle").value.length);

        if (!quillEditor) {
            quillEditor = new Quill("#descriptionEditor", {
                theme: "snow",
                placeholder: "Describe your addon or resource pack...",
                modules: {
                    toolbar: [
                        [{ header: [1, 2, 3, false] }],
                        ["bold", "italic", "underline", "strike"],
                        [{ list: "ordered" }, { list: "bullet" }],
                        ["blockquote", "link"],
                        ["clean"]
                    ]
                }
            });
        }

        quillEditor.setText("");

        if (existing?.description) {
            quillEditor.clipboard.dangerouslyPasteHTML(
                cleanDescription(existing.description),
                "silent"
            );
        }

        renderSelectedModFile();
        renderCoverPreview();
        renderScreenshotPreviews();
        renderYouTubePreview();
        setWizardStep(1);

        // Main pack file
        $("modFile").onchange = () => {
            const file = $("modFile").files?.[0] || null;
            if (!file) return;

            try {
                validatePackFile(file);
                wizard.modFile = file;
                renderSelectedModFile();
                showUploadError("");
            } catch (error) {
                $("modFile").value = "";
                wizard.modFile = null;
                renderSelectedModFile();
                notify(error.message, "error");
            }
        };

        $("removeModFile").onclick = () => {
            $("modFile").value = "";
            wizard.modFile = null;
            renderSelectedModFile();
        };

        // Cover image
        $("coverFile").onchange = () => {
            const file = $("coverFile").files?.[0] || null;
            if (!file) return;

            try {
                validateImageFile(file);

                if (wizard.coverObjectURL) {
                    URL.revokeObjectURL(wizard.coverObjectURL);
                }

                wizard.coverFile = file;
                wizard.coverObjectURL = URL.createObjectURL(file);
                renderCoverPreview();
                showUploadError("");
            } catch (error) {
                $("coverFile").value = "";
                wizard.coverFile = null;
                wizard.coverObjectURL = null;
                renderCoverPreview();
                notify(error.message, "error");
            }
        };

        $("removeCover").onclick = () => {
            if (wizard.coverObjectURL) {
                URL.revokeObjectURL(wizard.coverObjectURL);
            }

            wizard.coverObjectURL = null;
            wizard.coverFile = null;
            $("coverFile").value = "";
            renderCoverPreview();
        };

        // Screenshots
        $("screenshotFiles").onchange = () => {
            const files = Array.from(
                $("screenshotFiles").files || []
            );

            $("screenshotFiles").value = "";

            if (!files.length) return;

            try {
                files.forEach(validateImageFile);

                const kept =
                    (wizard.existing?.screenshots || [])
                        .filter(path =>
                            !wizard.removedScreenshots.has(path)
                        ).length;

                const available =
                    MAX_SCREENSHOTS -
                    kept -
                    wizard.newScreenshots.length;

                if (files.length > available) {
                    throw new Error(
                        `You can add only ${Math.max(0, available)} more screenshot(s).`
                    );
                }

                files.forEach(file => {
                    const duplicate = wizard.newScreenshots.some(item =>
                        item.file.name === file.name &&
                        item.file.size === file.size &&
                        item.file.lastModified === file.lastModified
                    );

                    if (!duplicate) {
                        wizard.newScreenshots.push({
                            file,
                            objectURL: URL.createObjectURL(file)
                        });
                    }
                });

                renderScreenshotPreviews();
                showUploadError("");
            } catch (error) {
                notify(error.message, "error");
            }
        };

        $("youtubeURL").oninput = renderYouTubePreview;

        $("packTitle").oninput = () => {
            $("titleCharacters").textContent =
                String($("packTitle").value.length);
        };

        $("previousStep").onclick = () => {
            if (wizard && wizard.step > 1 && !wizard.busy) {
                setWizardStep(wizard.step - 1);
            }
        };

        $("nextStep").onclick = () => {
            if (!wizard || wizard.busy) return;

            try {
                validateWizardStep(wizard.step);
                setWizardStep(wizard.step + 1);
            } catch (error) {
                showUploadError(error.message);
                notify(error.message, "error");
            }
        };

        $("cancelUpload").onclick = () => {
            if (wizard?.busy) return;

            const discard = window.confirm(
                "Cancel this upload and discard unsaved changes?"
            );

            if (!discard) return;

            cleanupWizard();
            navigate("#/admin");
        };

        $("uploadForm").onsubmit = async event => {
            event.preventDefault();

            if (!wizard || wizard.busy) return;

            if (wizard.step !== 6) {
                try {
                    validateWizardStep(wizard.step);
                    setWizardStep(wizard.step + 1);
                } catch (error) {
                    showUploadError(error.message);
                    notify(error.message, "error");
                }

                return;
            }

            await publishCurrentPack();
        };

        setupDropZone("modDropZone", "modFile");
        setupDropZone("coverDropZone", "coverFile");
        setupDropZone("screenshotDropZone", "screenshotFiles");
    }

    function setWizardBusy(busy) {
        if (!wizard) return;

        wizard.busy = busy;

        document
            .querySelectorAll("#uploadForm button, #uploadForm input")
            .forEach(element => {
                element.disabled = busy;
            });

        $("cancelUpload").disabled = busy;

        if (!busy) {
            setWizardStep(wizard.step);
        }
    }

    async function uploadToStorage(file, folder) {
        const extension = file.name
            .split(".")
            .pop()
            .toLowerCase();

        const path = `${folder}/${newID()}.${extension}`;

        let contentType;

        if (folder === "images") {
            contentType =
                extension === "png" ? "image/png" : "image/jpeg";
        } else {
            contentType =
                extension === "zip"
                    ? "application/zip"
                    : "application/octet-stream";
        }

        const { data, error } = await db.storage
            .from(BUCKET)
            .upload(path, file, {
                cacheControl: "3600",
                upsert: false,
                contentType
            });

        if (error) throw error;

        return data.path;
    }

    async function removeStorageFiles(paths) {
        const uniquePaths = [...new Set(paths.filter(Boolean))];

        if (!uniquePaths.length) return;

        const { error } = await db.storage
            .from(BUCKET)
            .remove(uniquePaths);

        if (error) throw error;
    }

    async function publishCurrentPack() {
        if (!wizard) return;

        // Validate every step again before publishing.
        for (let step = 1; step <= 6; step++) {
            try {
                validateWizardStep(step);
            } catch (error) {
                setWizardStep(step);
                showUploadError(error.message);
                notify(error.message, "error");
                return;
            }
        }

        const owner = await refreshOwnerStatus();

        if (!owner) {
            notify("Please sign in with the owner account.", "error");
            navigate("#/admin");
            return;
        }

        const activeWizard = wizard;
        const existing = activeWizard.existing;
        const stagedPaths = [];
        let databaseWriteStarted = false;

        setWizardBusy(true);
        showUploadError("");
        setUploadStatus("Preparing your pack files...");

        try {
            let filePath = existing?.file_path || "";
            let fileName = existing?.file_name || "";
            let fileSize = Number(existing?.file_size) || 0;
            let coverPath = existing?.cover_path || "";

            if (activeWizard.modFile) {
                setUploadStatus("Uploading main pack file...");
                filePath = await uploadToStorage(
                    activeWizard.modFile,
                    "files"
                );
                stagedPaths.push(filePath);
                fileName = activeWizard.modFile.name;
                fileSize = activeWizard.modFile.size;
            }

            if (activeWizard.coverFile) {
                setUploadStatus("Uploading cover image...");
                coverPath = await uploadToStorage(
                    activeWizard.coverFile,
                    "images"
                );
                stagedPaths.push(coverPath);
            }

            const screenshots =
                (existing?.screenshots || [])
                    .filter(path =>
                        !activeWizard.removedScreenshots.has(path)
                    );

            for (
                let i = 0;
                i < activeWizard.newScreenshots.length;
                i++
            ) {
                setUploadStatus(
                    `Uploading screenshot ${i + 1} of ${activeWizard.newScreenshots.length}...`
                );

                const path = await uploadToStorage(
                    activeWizard.newScreenshots[i].file,
                    "images"
                );

                screenshots.push(path);
                stagedPaths.push(path);
            }

            const youtubeURL = $("youtubeURL").value.trim();

            const record = {
                title: $("packTitle").value.trim(),
                category: selectedCategory(),
                description: cleanDescription(
                    quillEditor.root.innerHTML
                ),
                cover_path: coverPath,
                file_path: filePath,
                file_name: fileName,
                file_size: fileSize,
                screenshots,
                youtube_id: youtubeURL
                    ? parseYouTubeID(youtubeURL)
                    : null,
                updated_at: new Date().toISOString()
            };

            setUploadStatus("Saving pack details...");

            databaseWriteStarted = true;

            let result;

            if (existing) {
                result = await db
                    .from("mods")
                    .update(record)
                    .eq("id", existing.id)
                    .select("*")
                    .single();
            } else {
                result = await db
                    .from("mods")
                    .insert(record)
                    .select("*")
                    .single();
            }

            if (result.error) throw result.error;

            const saved = result.data;

            if (!saved) {
                throw new Error("The database did not confirm the post.");
            }

            // Remove old files only after the database update succeeds.
            if (existing) {
                const oldPaths = [
                    existing.file_path,
                    existing.cover_path,
                    ...(existing.screenshots || [])
                ].filter(Boolean);

                const stillUsed = new Set([
                    saved.file_path,
                    saved.cover_path,
                    ...(saved.screenshots || [])
                ]);

                const unusedPaths = oldPaths.filter(
                    path => !stillUsed.has(path)
                );

                try {
                    await removeStorageFiles(unusedPaths);
                } catch {
                    console.warn(
                        "Some replaced files may need manual cleanup."
                    );
                }
            }

            modsCache = null;

            setWizardBusy(false);
            cleanupWizard();

            notify(
                existing
                    ? "Pack updated successfully!"
                    : "Pack published successfully!",
                "success"
            );

            navigate(`#/pack/${saved.id}`);
        } catch (error) {
            // If upload failed before the database write, remove staged files.
            // If the database request was attempted, leave staged files in
            // place because the final server result might be uncertain.
            if (!databaseWriteStarted && stagedPaths.length) {
                try {
                    await removeStorageFiles(stagedPaths);
                } catch {
                    console.warn("Some temporary files may need cleanup.");
                }
            }

            if (wizard === activeWizard) {
                setWizardBusy(false);
                setUploadStatus("", false);
                showUploadError(error.message || "Upload failed.");
                notify(error.message || "Upload failed.", "error");
            }
        }
    }

    async function renderUploadPage(id, token) {
        const owner = await refreshOwnerStatus();

        if (token !== routeToken) return;

        if (!owner) {
            showPage("adminLoginPage");
            document.title = "Owner Login — BLOCKVAULT";
            showLoginError("Sign in with the authorized owner account.");
            return;
        }

        let existing = null;

        if (id) {
            const { data, error } = await db
                .from("mods")
                .select("*")
                .eq("id", id)
                .maybeSingle();

            if (token !== routeToken) return;

            if (error) {
                showErrorPage(
                    "Could not open this pack",
                    error.message,
                    "500"
                );
                return;
            }

            if (!data) {
                showErrorPage(
                    "Pack not found",
                    "This pack may have been deleted.",
                    "404"
                );
                return;
            }

            existing = data;
        }

        document.title = existing
            ? "Edit Pack — BLOCKVAULT"
            : "Upload Pack — BLOCKVAULT";

        initializeWizard(existing);
    }

    // =============================================
    // SHARE BUTTON
    // =============================================

    async function shareCurrentPack() {
        const url = window.location.href;
        const title = currentMod?.title || "Minecraft pack";

        try {
            if (navigator.share) {
                await navigator.share({
                    title,
                    text: `Check out ${title} on BLOCKVAULT`,
                    url
                });
                return;
            }

            if (navigator.clipboard?.writeText) {
                await navigator.clipboard.writeText(url);
                notify("Pack link copied.", "success");
                return;
            }

            const temporary = document.createElement("textarea");
            temporary.value = url;
            document.body.appendChild(temporary);
            temporary.select();
            document.execCommand("copy");
            temporary.remove();

            notify("Pack link copied.", "success");
        } catch (error) {
            if (error?.name !== "AbortError") {
                notify("Could not share this link.", "error");
            }
        }
    }

    // =============================================
    // ROUTER
    // =============================================

    async function route() {
        if (!db) return;

        const token = ++routeToken;
        const routeInfo = readRoute();

        updateNavigation(routeInfo);
        setAdminNavigation();

        const loadingScreen = $("loadingScreen");
        if (loadingScreen) loadingScreen.hidden = true;

        if (wizard?.busy) {
            notify("Please wait for the upload to finish.", "info");
            return;
        }

        if (wizard && routeInfo.type !== "upload") {
            cleanupWizard();
        }

        window.scrollTo({ top: 0, behavior: "instant" });

        if (routeInfo.type === "home") {
            await renderHome(routeInfo.category, token);
            return;
        }

        if (routeInfo.type === "detail") {
            await renderDetail(routeInfo.id, token);
            return;
        }

        if (routeInfo.type === "admin") {
            await renderAdmin(token);
            return;
        }

        if (routeInfo.type === "upload") {
            await renderUploadPage(routeInfo.id, token);
            return;
        }

        showErrorPage(
            "Page Not Found",
            "The page you are looking for does not exist.",
            "404"
        );
    }

    // =============================================
    // EVENT HANDLERS
    // =============================================

    function setupEvents() {
        if ($("currentYear")) {
            $("currentYear").textContent =
                String(new Date().getFullYear());
        }

        // All internal hash links
        document.addEventListener("click", event => {
            const link = event.target.closest('a[href^="#/"]');
            if (!link) return;

            if (wizard?.busy) {
                event.preventDefault();
                notify("Please wait for the upload to finish.", "info");
                return;
            }

            event.preventDefault();

            if ($("mobileMenu")) $("mobileMenu").hidden = true;
            if ($("mobileMenuButton")) {
                $("mobileMenuButton").setAttribute(
                    "aria-expanded",
                    "false"
                );
            }

            navigate(link.getAttribute("href"));
        });

        window.addEventListener("hashchange", route);

        // Search
        if ($("searchForm")) {
            $("searchForm").addEventListener("submit", event => {
                event.preventDefault();

                const routeInfo = readRoute();

                if (routeInfo.type !== "home") {
                    navigate("#/");
                } else {
                    renderHomeGrid();
                }
            });
        }

        if ($("searchInput")) {
            $("searchInput").addEventListener("input", event => {
                searchTerm = event.target.value;

                if ($("clearSearch")) {
                    $("clearSearch").hidden = !searchTerm;
                }

                if (readRoute().type === "home") {
                    displayLimit = PAGE_SIZE;
                    renderHomeGrid();
                }
            });
        }

        if ($("clearSearch")) {
            $("clearSearch").addEventListener("click", () => {
                searchTerm = "";
                $("searchInput").value = "";
                $("clearSearch").hidden = true;

                if (readRoute().type === "home") {
                    renderHomeGrid();
                } else {
                    navigate("#/");
                }
            });
        }

        // Category filters
        document.querySelectorAll(".category-btn").forEach(button => {
            button.addEventListener("click", () => {
                const category = button.dataset.category;

                navigate(
                    category === "addon"
                        ? "#/category/addon"
                        : category === "resource"
                            ? "#/category/resource"
                            : "#/"
                );
            });
        });

        if ($("sortSelect")) {
            $("sortSelect").addEventListener("change", () => {
                displayLimit = PAGE_SIZE;
                renderHomeGrid();
            });
        }

        if ($("loadMoreButton")) {
            $("loadMoreButton").addEventListener("click", () => {
                displayLimit += PAGE_SIZE;
                renderHomeGrid();
            });
        }

        if ($("exploreButton")) {
            $("exploreButton").addEventListener("click", () => {
                $("browseSection")?.scrollIntoView({
                    behavior: "smooth",
                    block: "start"
                });
            });
        }

        if ($("resetFilters")) {
            $("resetFilters").addEventListener("click", () => {
                searchTerm = "";
                currentCategory = "all";
                displayLimit = PAGE_SIZE;

                if ($("searchInput")) $("searchInput").value = "";
                if ($("clearSearch")) $("clearSearch").hidden = true;

                navigate("#/");
            });
        }

        // Mobile menu
        if ($("mobileMenuButton")) {
            $("mobileMenuButton").addEventListener("click", () => {
                const menu = $("mobileMenu");
                menu.hidden = !menu.hidden;

                $("mobileMenuButton").setAttribute(
                    "aria-expanded",
                    String(!menu.hidden)
                );
            });
        }

        // Login
        if ($("adminLoginForm")) {
            $("adminLoginForm").addEventListener(
                "submit",
                handleLogin
            );
        }

        if ($("togglePassword")) {
            $("togglePassword").addEventListener("click", () => {
                const input = $("adminPassword");
                const icon = $("togglePassword").querySelector("i");

                const show = input.type === "password";
                input.type = show ? "text" : "password";

                icon.className = show
                    ? "fa-solid fa-eye-slash"
                    : "fa-solid fa-eye";
            });
        }

        if ($("logoutButton")) {
            $("logoutButton").addEventListener("click", logout);
        }

        if ($("createPostButton")) {
            $("createPostButton").addEventListener("click", () => {
                navigate("#/admin/new");
            });
        }

        if ($("adminSearch")) {
            $("adminSearch").addEventListener(
                "input",
                renderAdminPosts
            );
        }

        // Comments
        if ($("commentForm")) {
            $("commentForm").addEventListener(
                "submit",
                submitComment
            );
        }

        if ($("commentMessage")) {
            $("commentMessage").addEventListener("input", event => {
                if ($("commentCharacters")) {
                    $("commentCharacters").textContent =
                        String(event.target.value.length);
                }
            });
        }

        if ($("loadMoreComments")) {
            $("loadMoreComments").addEventListener("click", () => {
                loadComments(false, routeToken);
            });
        }

        // Delete confirmation dialog
        if ($("cancelDelete")) {
            $("cancelDelete").addEventListener("click", () => {
                resolveDeleteDialog(false);
            });
        }

        if ($("confirmDelete")) {
            $("confirmDelete").addEventListener("click", () => {
                resolveDeleteDialog(true);
            });
        }

        if ($("deleteDialog")) {
            $("deleteDialog").addEventListener("cancel", () => {
                if (deleteResolver) {
                    const resolve = deleteResolver;
                    deleteResolver = null;
                    resolve(false);
                }
            });
        }

        // Screenshot viewer
        if ($("closeViewer")) {
            $("closeViewer").addEventListener("click", () => {
                $("imageViewer").close();
            });
        }

        if ($("previousImage")) {
            $("previousImage").addEventListener("click", () => {
                viewerIndex--;
                updateViewer();
            });
        }

        if ($("nextImage")) {
            $("nextImage").addEventListener("click", () => {
                viewerIndex++;
                updateViewer();
            });
        }

        if ($("imageViewer")) {
            $("imageViewer").addEventListener("click", event => {
                if (event.target === $("imageViewer")) {
                    $("imageViewer").close();
                }
            });
        }

        // Share button
        if ($("shareButton")) {
            $("shareButton").addEventListener(
                "click",
                shareCurrentPack
            );
        }

        // Back to top
        if ($("backToTop")) {
            window.addEventListener("scroll", () => {
                $("backToTop").hidden = window.scrollY < 450;
            });

            $("backToTop").addEventListener("click", () => {
                window.scrollTo({
                    top: 0,
                    behavior: "smooth"
                });
            });
        }
    }

    // =============================================
    // INITIALIZE APP
    // =============================================

    async function initialize() {
        setupEvents();

        const loadingScreen = $("loadingScreen");
        if (loadingScreen) loadingScreen.hidden = false;

        if (
            !CONFIG.supabaseUrl ||
            !CONFIG.supabaseKey ||
            CONFIG.supabaseUrl.includes("YOUR_") ||
            CONFIG.supabaseKey.includes("YOUR_")
        ) {
            showErrorPage(
                "Supabase configuration missing",
                "Check that config.js contains your Project URL and Publishable Key.",
                "500"
            );
            if (loadingScreen) loadingScreen.hidden = true;
            return;
        }

        if (
            !window.supabase ||
            typeof window.supabase.createClient !== "function" ||
            !window.DOMPurify ||
            !window.Quill
        ) {
            showErrorPage(
                "A required library did not load",
                "Check your internet connection, then reload the page.",
                "500"
            );
            if (loadingScreen) loadingScreen.hidden = true;
            return;
        }

        try {
            db = window.supabase.createClient(
                CONFIG.supabaseUrl,
                CONFIG.supabaseKey,
                {
                    auth: {
                        persistSession: true,
                        autoRefreshToken: true,
                        detectSessionInUrl: true
                    }
                }
            );

            db.auth.onAuthStateChange(event => {
                if (
                    event === "SIGNED_IN" ||
                    event === "SIGNED_OUT" ||
                    event === "TOKEN_REFRESHED"
                ) {
                    // Supabase recommends doing follow-up work outside
                    // the auth callback.
                    window.setTimeout(async () => {
                        const previousOwnerState = isOwner;
                        await refreshOwnerStatus();

                        if (
                            previousOwnerState !== isOwner &&
                            (
                                readRoute().type === "admin" ||
                                readRoute().type === "upload"
                            )
                        ) {
                            route();
                        }

                        if (currentMod) {
                            loadComments(true, routeToken);
                        }
                    }, 0);
                }
            });

            await refreshOwnerStatus();

            if (loadingScreen) loadingScreen.hidden = true;

            await route();
        } catch (error) {
            if (loadingScreen) loadingScreen.hidden = true;

            showErrorPage(
                "Could not connect to Supabase",
                error.message || "Check your project settings.",
                "500"
            );
        }
    }

    initialize();
})();
