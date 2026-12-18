local wk = require("which-key")

wk.setup({
	preset = "helix",
	delay = 300,
	icons = {
		mappings = false,
	},
})

wk.add({
	{ "<leader>c", group = "Code" },
	{ "<leader>f", group = "Find" },
	{ "<leader>b", group = "Buffers" },
	{ "<leader>bd", group = "Delete" },
	{ "<leader>v", group = "Vim" },
	{ "<leader>vp", group = "vim.pack" },
	{ "<leader>g", group = "Search LSP" },
	{ "<leader>G", group = "Git" },
	{ "<leader>t", group = "Toggle" },
	{ "<leader>h", group = "Help" },
	{ "<leader>hM", group = "Mini" },
	{ "<leader>d", group = "DAP" },
})

-- Multicursors
wk.add({
	{ "<leader>m", group = "Multicursor" },
	{ "<leader>mt", "Q", desc = "Toggle cursor here" },
	{ "<leader>mw", "zq*", desc = "Cursors at every matching word" },
	{ "<leader>mr", "gQ", desc = "Restore cleared cursors" },
	{
		"<leader>mh",
		"<cmd>help multicursor<CR>",
		desc = "Multicursor help",
	},
})
