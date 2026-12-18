require("nvim-treesitter").install({
	"bash",
	"lua",
	"python",
	"rust",
	"javascript",
	"zig",
	"go",
	"markdown",
	"markdown_inline",
	"json",
	"toml",
	"typescript",
	"tsx",
	"gotmpl",
	"helm",
	"yaml",
	"java",
	-- Neovim bundles vim, vimdoc and query parsers, but nvim-treesitter's queries
	-- expect its own versions of them.
	"vim",
	"vimdoc",
	"query",
	"html",
	"css",
	"diff",
	"gitcommit",
	"dockerfile",
	"xml",
})

-- highlighting
local treesitter_group = vim.api.nvim_create_augroup("TreesitterAutostart", { clear = true })

vim.api.nvim_create_autocmd("FileType", {
	group = treesitter_group,
	pattern = "*",
	callback = function(args)
		pcall(vim.treesitter.start, args.buf)
	end,
})

-- folds
-- Set the global values so every window and buffer gets treesitter folds. Setting
-- them per window (vim.wo[0][0]) only reached the first file opened. Buffers
-- without a parser get no folds: foldexpr() returns 0 for them.
vim.o.foldexpr = "v:lua.vim.treesitter.foldexpr()"
vim.o.foldmethod = "expr"
