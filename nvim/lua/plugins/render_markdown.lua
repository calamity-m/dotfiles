local map = vim.keymap.set

-- Renders markdown buffers and git commit messages, shows the raw text on the
-- cursor line, and takes icons from mini.icons.
require("render-markdown").setup({
	code = {
		-- Keep the fence lines on screen as thin bars instead of hiding them,
		-- so a block without a language still has a line to land on.
		border = "thin",
	},
})

map("n", "<leader>tm", function()
	require("render-markdown").buf_toggle()
end, { desc = "Toggle Markdown Rendering" })
