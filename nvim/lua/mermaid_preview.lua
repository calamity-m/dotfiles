-- Draws the Mermaid block under the cursor as text in a float, using termaid.
local M = {}

---@return string? source The block's diagram, or nil when the cursor isn't in a Mermaid block.
local function block_at_cursor()
	local node = vim.treesitter.get_node({ ignore_injections = true })
	while node and node:type() ~= "fenced_code_block" do
		node = node:parent()
	end
	if not node then
		return nil
	end

	local lang, source
	for child in node:iter_children() do
		if child:type() == "info_string" then
			lang = vim.treesitter.get_node_text(child, 0):match("^%s*(%S+)")
		elseif child:type() == "code_fence_content" then
			source = vim.treesitter.get_node_text(child, 0)
		end
	end
	if lang == "mermaid" then
		return source or ""
	end
end

---@param lines string[]
local function show(lines)
	local width = 0
	for _, line in ipairs(lines) do
		width = math.max(width, vim.fn.strdisplaywidth(line))
	end
	width = math.min(width, vim.o.columns - 4)
	local height = math.min(#lines, vim.o.lines - 6)

	local buf = vim.api.nvim_create_buf(false, true)
	vim.api.nvim_buf_set_lines(buf, 0, -1, false, lines)
	vim.bo[buf].modifiable = false
	vim.bo[buf].bufhidden = "wipe"

	local win = vim.api.nvim_open_win(buf, true, {
		relative = "editor",
		width = width,
		height = height,
		row = math.floor((vim.o.lines - height) / 2) - 1,
		col = math.floor((vim.o.columns - width) / 2) - 1,
		style = "minimal",
		border = "rounded",
		title = " mermaid ",
		title_pos = "center",
	})
	vim.wo[win].wrap = false

	for _, key in ipairs({ "q", "<Esc>" }) do
		vim.keymap.set("n", key, "<cmd>close<CR>", { buffer = buf, nowait = true, desc = "Close" })
	end
end

function M.open()
	if vim.fn.executable("termaid") == 0 then
		vim.notify("termaid isn't installed (mise install pypi:termaid)", vim.log.levels.ERROR)
		return
	end
	local source = block_at_cursor()
	if not source then
		vim.notify("No Mermaid block under the cursor", vim.log.levels.WARN)
		return
	end

	-- Leave room for the float's border and a margin.
	local width = vim.o.columns - 6
	vim.system({ "termaid", "--width", tostring(width) }, { stdin = source, text = true }, function(result)
		vim.schedule(function()
			if result.code ~= 0 then
				local message = vim.trim(result.stderr ~= "" and result.stderr or result.stdout)
				vim.notify("termaid: " .. message, vim.log.levels.ERROR)
				return
			end
			-- termaid warns on stderr when a diagram can't fit the width.
			if result.stderr ~= "" then
				vim.notify("termaid: " .. vim.trim(result.stderr), vim.log.levels.WARN)
			end
			-- Drop trailing blank lines only: leading spaces line the diagram up.
			local output = result.stdout:gsub("%s+$", "")
			if output == "" then
				vim.notify("termaid drew nothing for this block", vim.log.levels.WARN)
				return
			end
			show(vim.split(output, "\n"))
		end)
	end)
end

return M
