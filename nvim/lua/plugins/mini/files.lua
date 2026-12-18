local MiniFiles = require("mini.files")

-- Toggle the explorer, selecting the current file when it exists on disk.
vim.keymap.set("n", "<leader>e", function()
	-- close() returns nil when no explorer was open, so only then do we open one.
	if MiniFiles.close() == nil then
		-- Buffer 0 means the current buffer. Unnamed buffers have an empty path.
		local path = vim.api.nvim_buf_get_name(0)
		local cwd = vim.fn.getcwd()
		-- A branch is an ordered list of paths, each inside the previous directory.
		-- Start with the file and add its parents to the front below.
		local branch = { path }

		-- Only build a branch for an existing, readable file.
		if vim.fn.filereadable(path) == 1 then
			-- ':h' removes the last path component, giving us the parent directory.
			local parent = vim.fn.fnamemodify(path, ":h")
			-- Walk upwards until we reach cwd or the filesystem root.
			-- At the root, asking for the parent returns the same path.
			while parent ~= cwd and parent ~= vim.fn.fnamemodify(parent, ":h") do
				-- Inserting at position 1 keeps the branch ordered from parent to child.
				table.insert(branch, 1, parent)
				parent = vim.fn.fnamemodify(parent, ":h")
			end

			-- Reaching cwd means the file is somewhere inside it.
			-- Example branch: { '/project', '/project/src', '/project/src/main.lua' }.
			if parent == cwd then
				table.insert(branch, 1, cwd)
				-- The opening directory becomes the anchor used by our custom go_out.
				-- Keep that boundary at cwd; false starts fresh instead of restoring history.
				MiniFiles.open(cwd, false)
				-- Including the file positions the directory cursor on its entry.
				-- It also adds a file preview, even with the usual preview option disabled.
				MiniFiles.set_branch(branch)
				-- Remove the final item (the file) and display only the directories.
				-- mini.files remembers the cursor position, so the file stays selected
				-- while its preview disappears. The cwd anchor is unchanged.
				table.remove(branch)
				MiniFiles.set_branch(branch)
				-- Opening is complete; skip the fallback below.
				return
			end
		end

		-- Fallback: a file outside cwd opens with its parent directory as the anchor.
		-- Unnamed buffers and files that aren't readable on disk open at cwd instead.
		-- Lua's `condition and value_a or value_b` selects between these two paths.
		MiniFiles.open(vim.fn.filereadable(path) == 1 and path or cwd, false)
	end
end, {
	desc = "Explorer Toggle",
})

-- Create custom 'go_in' and 'go_out' functions
vim.api.nvim_create_autocmd("User", {
	pattern = "MiniFilesBufferCreate",
	callback = function(args)
		-- Define a custom go_in, which only allows entering into directories
		local go_in = function()
			local entry = MiniFiles.get_fs_entry()
			-- If the entry exists and is a directory we'll go in, otherwise do nothing
			if entry and entry.fs_type == "directory" then
				MiniFiles.go_in()
			end
		end

		-- Define a custom go_out which only allows climbing to the reset anchor
		local go_out = function()
			-- Get the lua table state from the explorer, returning early if our state is empty
			local state = MiniFiles.get_explorer_state()
			if not state then
				return
			end

			-- Find the focused directory
			local index = state.depth_focus
			local current_directory = state.branch[index]

			-- Check our current directory != our state anchor. If our state anchor is the same
			-- as the current directory, we won't let the explorer go out and do nothing instead.

			if current_directory ~= state.anchor then
				MiniFiles.go_out()
			end
		end

		-- Apply the above functions to multiple keys
		for _, key in ipairs({ "l", "<Right>" }) do
			vim.keymap.set("n", key, go_in, {
				buffer = args.data.buf_id,
				desc = "Enter directory",
			})
		end

		for _, key in ipairs({ "h", "<Left>" }) do
			vim.keymap.set("n", key, go_out, {
				buffer = args.data.buf_id,
				desc = "Leave directory",
			})
		end
	end,
})

-- Git integrations

-- mini.files gives sort() all entries in a directory, but highlight() only one
-- entry at a time. We ask Git once in sort(), then let highlight() look up
-- the saved answer here instead of running Git again for every entry.
--
-- This table uses full paths as keys, rather than numeric list positions:
--   git_status['~/project/main.lua'] = 'modified'
-- A missing key returns nil, meaning clean (or not in a repository).
-- Both callbacks can access this table because it is local to this file,
-- outside either function.
local git_status = {}

-- When a directory holds several changed files, it shows the most important
-- status among them. A higher number wins.
local priority = {
	ignored = 1,
	untracked = 2,
	staged = 3,
	modified = 4,
	conflict = 5,
}

-- The highlight group for each status. The gitcommit*File groups are the ones
-- Vim uses for the file list in a commit message, and base16 colours them from
-- the theme. Their names follow that commit message: 'Selected' is staged and
-- 'Discarded' is changed but not staged.
local status_highlight = {
	ignored = "Comment",
	untracked = "gitcommitUntrackedFile",
	staged = "gitcommitSelectedFile",
	modified = "gitcommitDiscardedFile",
	conflict = "gitcommitUnmergedFile",
}

-- A Nerd Font glyph for each status, shown at the right of its line. Written as
-- '\u{...}' escapes, named after the font's glyph names, so they read the same in
-- any editor. Ignored entries have none: the dimmed name is enough.
local status_symbol = {
	untracked = "\u{f128}", -- fa-question
	staged = "\u{f046}", -- fa-check_square_o: ticked, ready to commit
	modified = "\u{f0131}", -- md-checkbox_blank_outline: not staged yet
	conflict = "\u{e727}", -- dev-git_merge
}

-- Extmarks belong to a namespace, so we can clear ours without touching mini.files' own.
local git_ns = vim.api.nvim_create_namespace("mini_files_git")

-- mini.files fires this after it writes a directory's lines into a buffer,
-- which is after sort() has filled in git_status.
vim.api.nvim_create_autocmd("User", {
	pattern = "MiniFilesBufferUpdate",
	callback = function(args)
		local buf_id = args.data.buf_id
		vim.api.nvim_buf_clear_namespace(buf_id, git_ns, 0, -1)

		for line = 1, vim.api.nvim_buf_line_count(buf_id) do
			local entry = MiniFiles.get_fs_entry(buf_id, line)
			local status = entry and git_status[entry.path]
			local symbol = status and status_symbol[status]
			if symbol then
				-- Lines count from 0 in the extmark API, but from 1 in get_fs_entry().
				vim.api.nvim_buf_set_extmark(buf_id, git_ns, line - 1, 0, {
					virt_text = { { symbol, status_highlight[status] } },
					-- Right-aligned, but kept after the name when the window is narrow.
					virt_text_pos = "eol_right_align",
				})
			end
		end
	end,
})

-- Turn Git's two-letter status code into one of the names above.
-- X (first letter) describes the index, i.e. what is staged.
-- Y (second letter) describes the working tree, i.e. what is not staged yet.
-- A space means no change on that side. `git status --help` lists every code.
local parse_status = function(code)
	local x, y = code:sub(1, 1), code:sub(2, 2)

	if code == "!!" then
		return "ignored"
	elseif code == "??" then
		return "untracked"
	-- 'U' on either side, or both sides adding or both deleting, is a merge conflict.
	elseif x == "U" or y == "U" or code == "AA" or code == "DD" then
		return "conflict"
	-- Anything in the working tree has not been staged yet. This includes 'MM':
	-- a file that was staged, then edited again.
	elseif y ~= " " then
		return "modified"
	end

	-- Only the index side changed: everything is staged.
	return "staged"
end

-- Save a status for a path, unless it already has a more important one.
local merge_status = function(path, status)
	local current = git_status[path]
	if not current or priority[status] > priority[current] then
		git_status[path] = status
	end
end

-- mini.files calls this with a list of entries from ONE directory.
-- Each entry is a table containing fields such as entry.path and entry.fs_type.
local sort_with_git_status = function(entries)
	-- #entries is the number of items. With no entries, there is nothing to check
	-- (and no entries[1] from which to work out the parent directory).
	if #entries == 0 then
		return entries
	end

	-- ipairs visits each list item, giving us its index and value.
	-- We don't need the index, so use the conventional name `_` to ignore it.
	for _, entry in ipairs(entries) do
		-- Remove any answer saved for this path on a previous directory read.
		-- Otherwise, a file that was committed since could keep its old colour.
		git_status[entry.path] = nil
	end

	-- entries[1] is the first entry (Lua lists start at 1).
	-- fnamemodify(path, ':h') removes the final path component:
	-- '~/project/main.lua' becomes '~/project'.
	-- All these entries share that parent directory.
	local parent = vim.fn.fnamemodify(entries[1].path, ":h")

	-- Git prints paths relative to the top of the repository, so we need that
	-- directory to rebuild full paths. vim.fs.root() walks up from `parent` until
	-- it finds a directory containing '.git', without starting a process.
	-- Outside a repository it returns nil, and there is nothing more to do.
	local root = vim.fs.root(parent, ".git")
	if not root then
		return MiniFiles.default_sort(entries)
	end

	-- Run one Git process, passing each command argument as a separate list item:
	--   -C parent           Run Git from this directory.
	--   status              Report changed, untracked and (with the next flag) ignored paths.
	--   --porcelain=v1      Use the stable, script-friendly format: 'XY path'.
	--   -z                  End each item with a NUL character, and never quote paths.
	--   --ignored=matching  Include ignored paths. An ignored directory is listed once,
	--                       as 'build/', rather than every file inside it.
	--   -- .                Only report paths inside `parent` ('.' is relative to -C).
	--
	-- '\0' is Lua's escape for a NUL character. Unlike a newline, it cannot occur
	-- in a filename, so it safely separates even filenames containing newlines.
	--
	-- vim.system() starts the process. :wait() waits for it to finish and returns
	-- a result table containing its exit code, standard output, and error output.
	local result = vim.system({
		"git",
		"-C",
		parent,
		"status",
		"--porcelain=v1",
		"-z",
		"--ignored=matching",
		"--",
		".",
	}):wait()

	-- Any non-zero code is an error. The cleared entries stay uncoloured.
	if result.code ~= 0 then
		return MiniFiles.default_sort(entries)
	end

	-- Split the output into a Lua list. trimempty removes the empty item after
	-- the final separator; plain treats the separator as literal text.
	-- Each item looks like 'XY path', for example ' M nvim/init.lua'.
	local items = vim.split(result.stdout, "\0", { trimempty = true, plain = true })

	-- A `while` loop, rather than ipairs, because a rename uses two items and we
	-- need to skip the second one.
	local i = 1
	while i <= #items do
		local item = items[i]
		local status = parse_status(item:sub(1, 2))
		-- Characters 4 onwards are the path (character 3 is a space). Directories
		-- end with '/', which mini.files paths don't, so remove it.
		local path = root .. "/" .. item:sub(4):gsub("/$", "")

		-- A rename ('R') or copy ('C') is followed by an extra item holding the
		-- original path. We only colour what exists on disk, so skip it.
		local x = item:sub(1, 1)
		if x == "R" or x == "C" then
			i = i + 1
		end

		if vim.startswith(path, parent .. "/") then
			-- The path is inside this directory. The entry it belongs to is the first
			-- component after `parent`: for 'parent/src/deep/b.txt' that is 'parent/src'.
			local relative = path:sub(#parent + 2)
			local entry_path = parent .. "/" .. relative:match("^[^/]+")

			-- Exactly an entry, or a file further down that bubbles up to its directory.
			-- Ignored files don't bubble up: a directory holding one 'nvim.log' isn't
			-- itself ignored.
			if entry_path == path or status ~= "ignored" then
				merge_status(entry_path, status)
			end
		elseif path == parent or vim.startswith(parent, path .. "/") then
			-- Git reported this directory, or one containing it, as a whole: for
			-- example '?? newdir/' while we are listing 'newdir/sub'. Everything
			-- in here shares that status.
			for _, entry in ipairs(entries) do
				merge_status(entry.path, status)
			end
		end

		i = i + 1
	end

	-- This is still a sort callback: return the entries in mini.files' normal
	-- directory-first order. The Git check above only prepares highlighting data.
	return MiniFiles.default_sort(entries)
end

-- LSP integration: tell language servers when files are created, renamed or moved

-- Some servers update references when a file moves: vtsls rewrites imports, and
-- rust-analyzer rewrites `mod` declarations. mini.files has this built in, but
-- (as of December 2026) it only reports renames within one directory, not moves
-- to another directory. It can also skip a server when more than one is running.
-- So `lsp_timeout = 0` in the setup below turns that off, and this replaces it.
--
-- The protocol has two messages, and each server says which it supports:
--   workspace/willRenameFiles  A request: the server replies with edits to apply.
--                              (rust-analyzer uses this.)
--   workspace/didRenameFiles   A notification: the server makes any edits itself.
--                              (vtsls and lua_ls use this.)
-- Strictly, 'will' is sent before the rename. mini.files only reports a rename
-- after it happens. Servers haven't heard about it yet, so it mostly still works.
-- The exception is jdtls (Java): it updates a file renamed within its folder, but
-- returns nothing for a renamed package folder or a move to another package,
-- because it can no longer find the old package. To rename a package, use
-- <leader>cr on its name instead, which also moves the files. After moving one
-- class, jdtls offers a code action to fix its `package` line, and
-- <leader>ci (organize imports) fixes the files that import it.

-- Each server also lists filters: the kinds of paths it wants to hear about.
-- For example rust-analyzer only wants '**/*.rs' files and folders.
-- `kind` is 'file' or 'folder', which is how the protocol names them.
local matches_filters = function(filters, path, kind)
	for _, filter in ipairs(filters or {}) do
		local pattern = filter.pattern
		local glob = pattern.glob
		-- ignoreCase compares both sides in lower case.
		if type(pattern.options) == "table" and pattern.options.ignoreCase then
			glob, path = glob:lower(), path:lower()
		end

		-- A missing scheme or `matches` field means any.
		local scheme_ok = filter.scheme == nil or filter.scheme == "file"
		local kind_ok = pattern.matches == nil or pattern.matches == kind
		-- vim.glob.to_lpeg() turns a glob into a pattern object; :match() returns
		-- nil when the path doesn't fit it.
		if scheme_ok and kind_ok and vim.glob.to_lpeg(glob):match(path) then
			return true
		end
	end
	return false
end

-- Send one rename (or move) to every running server that wants it.
local notify_rename = function(from, to)
	-- The rename has already happened, so check the new path to see what it is.
	local kind = vim.fn.isdirectory(to) == 1 and "folder" or "file"
	local params = {
		files = { { oldUri = vim.uri_from_fname(from), newUri = vim.uri_from_fname(to) } },
	}

	for _, client in ipairs(vim.lsp.get_clients()) do
		-- vim.tbl_get() walks nested fields, returning nil if any is missing.
		local operations = vim.tbl_get(client.server_capabilities, "workspace", "fileOperations") or {}

		if operations.willRename and matches_filters(operations.willRename.filters, from, kind) then
			-- Wait up to a second for the server's edits, then apply them. They change
			-- buffers without saving them, as VS Code does: `:wa` writes them all.
			local response = client:request_sync("workspace/willRenameFiles", params, 1000)
			if response and response.result then
				vim.lsp.util.apply_workspace_edit(response.result, client.offset_encoding)
			end
		end

		if operations.didRename and matches_filters(operations.didRename.filters, from, kind) then
			client:notify("workspace/didRenameFiles", params)
		end
	end
end

-- Tell servers about a new file or folder. gopls asks for this on .go files.
-- Unlike a rename, the protocol expects this message after the file exists.
local notify_create = function(path)
	local kind = vim.fn.isdirectory(path) == 1 and "folder" or "file"
	local params = { files = { { uri = vim.uri_from_fname(path) } } }

	for _, client in ipairs(vim.lsp.get_clients()) do
		local operations = vim.tbl_get(client.server_capabilities, "workspace", "fileOperations") or {}
		if operations.didCreate and matches_filters(operations.didCreate.filters, path, kind) then
			client:notify("workspace/didCreateFiles", params)
		end
	end
end

-- mini.files fires these after each successful action, with full paths in
-- args.data. A rename stays in one directory; a move changes it. A create only
-- has `to`, the new path.
vim.api.nvim_create_autocmd("User", {
	pattern = { "MiniFilesActionRename", "MiniFilesActionMove" },
	callback = function(args)
		notify_rename(args.data.from, args.data.to)
	end,
})
vim.api.nvim_create_autocmd("User", {
	pattern = "MiniFilesActionCreate",
	callback = function(args)
		notify_create(args.data.to)
	end,
})

-- MiniFiles setup

MiniFiles.setup({
	mappings = {
		close = "<Esc>",
		go_in_plus = "<CR>",
		go_in = "",
		show_help = "?",
	},
	options = {
		-- Turn off mini.files' own LSP messages; notify_rename and notify_create above
		-- replace them. (It also forwarded deletions, which none of the servers here use.)
		lsp_timeout = 0,
	},
	content = {
		-- mini.files calls this for each entry and hides it when it returns false.
		-- It runs before sort(), so sort() never sees hidden entries.
		filter = function(entry)
			return entry.name ~= ".git"
		end,

		-- Pass the function itself; mini.files will call it with directory entries.
		sort = sort_with_git_status,

		-- mini.files calls this separately for each entry to choose its highlight.
		highlight = function(entry)
			-- Look up the status sort() saved, then the highlight group for it.
			local status = git_status[entry.path]
			if status then
				return status_highlight[status]
			end

			-- Clean entries (and those outside a repository) keep mini.files' usual highlight.
			return MiniFiles.default_highlight(entry)
		end,
	},
})
