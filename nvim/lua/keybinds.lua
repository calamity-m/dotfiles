local map = vim.keymap.set

-- Cycle through buffers
map("n", "<S-h>", "<cmd>bprevious<CR>", { desc = "Previous Buffer" })
map("n", "<S-l>", "<cmd>bnext<CR>", { desc = "Next Buffer" })
map("n", "<S-Tab>", "<cmd>bprevious<CR>", { desc = "Previous Buffer" })
map("n", "<C-Tab>", "<cmd>bnext<CR>", { desc = "Next Buffer" })

-- Window navigation, continuing into kitty windows at the edge
local navigate = require("keybinds.kitty_navigator").navigate
map("n", "<C-h>", function() navigate("h") end, { desc = "Window Left" })
map("n", "<C-j>", function() navigate("j") end, { desc = "Window Down" })
map("n", "<C-k>", function() navigate("k") end, { desc = "Window Up" })
map("n", "<C-l>", function() navigate("l") end, { desc = "Window Right" })
map("n", "<C-Left>", function() navigate("h") end, { desc = "Window Left" })
map("n", "<C-Down>", function() navigate("j") end, { desc = "Window Down" })
map("n", "<C-Up>", function() navigate("k") end, { desc = "Window Up" })
map("n", "<C-Right>", function() navigate("l") end, { desc = "Window Right" })
-- Alt also works while typing, as it did when kitty handled it.
local alt_modes = { "n", "x", "i", "t" }
map(alt_modes, "<M-h>", function() navigate("h") end, { desc = "Window Left" })
map(alt_modes, "<M-j>", function() navigate("j") end, { desc = "Window Down" })
map(alt_modes, "<M-k>", function() navigate("k") end, { desc = "Window Up" })
map(alt_modes, "<M-l>", function() navigate("l") end, { desc = "Window Right" })
map(alt_modes, "<M-Left>", function() navigate("h") end, { desc = "Window Left" })
map(alt_modes, "<M-Down>", function() navigate("j") end, { desc = "Window Down" })
map(alt_modes, "<M-Up>", function() navigate("k") end, { desc = "Window Up" })
map(alt_modes, "<M-Right>", function() navigate("l") end, { desc = "Window Right" })

-- Buffer management
map("n", "<leader>bdd", "<cmd>bdelete<CR>", { desc = "Delete Buffer" })
map("n", "<leader>bda", "<cmd>%bd<CR>", { desc = "Delete All Buffers" })
map("n", "<leader>bdo", "<cmd>%bd|e#|bd! #<CR>", { desc = "Delete Other Buffers" })
map("n", "<leader>bdA", "<cmd>%bd!<CR>", { desc = "Force Delete All Buffers" })
map("n", "<leader>bdO", "<cmd>%bd!|e#|bd! #<CR>", { desc = "Force Delete Other Buffers" })

-- Helpful clear search and multicursors on escape
map("n", "<Esc>", function()
	-- Clear search highlighting.
	vim.cmd.nohlsearch()

	-- Get the namespace Neovim uses to store multicursor marks.
	-- Despite the name, create_namespace returns the existing ID if it exists.
	local namespace = vim.api.nvim_create_namespace("nvim.multicursor")

	-- Remove all multicursor marks from the current buffer.
	vim.api.nvim_buf_clear_namespace(
		0, -- Buffer: 0 means the current buffer.
		namespace, -- Only clear marks belonging to multicursors.
		0, -- Start at line 0 (the first line).
		-1 -- End at the end of the buffer; -1 is a special sentinel.
	)
end, { desc = "Clear search highlights and multicursors" })

-- Blackhole registers, delete without affecting copy buffer
map("v", "<leader>dd", '"_d', { desc = "Delete Without Yank" })
map("v", "<leader>dc", '"_c', { desc = "Change Without Yank" })
map("n", "x", '"_x', { desc = "Delete Char Without Yank" })
map("v", "p", '"_dP', { desc = "Paste Without Yank Replace" })

-- Neovim troubleshooting
map("n", "<leader>M", "<cmd>messages<CR>", {
	desc = "Show messages",
})
