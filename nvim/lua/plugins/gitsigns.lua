local map = vim.keymap.set

-- Only used for blame. mini.diff draws the hunk signs, so gitsigns' own signs
-- and highlights are off.
require("gitsigns").setup({
	signcolumn = false,
	numhl = false,
	linehl = false,
	word_diff = false,
	current_line_blame = true,
	current_line_blame_opts = {
		-- At the window's right edge, clear of tiny-inline-diagnostic's messages.
		virt_text_pos = "right_align",
		delay = 100,
	},
})

map("n", "<leader>tb", function()
	require("gitsigns").toggle_current_line_blame()
end, { desc = "Toggle Git Blame" })

-- Blame for the whole file in a panel on the left that scrolls with it. Closes
-- the panel instead when one is open in this tab.
map("n", "<leader>Gb", function()
	for _, win in ipairs(vim.api.nvim_tabpage_list_wins(0)) do
		if vim.bo[vim.api.nvim_win_get_buf(win)].filetype == "gitsigns-blame" then
			vim.api.nvim_win_close(win, false)
			return
		end
	end
	require("gitsigns").blame()
end, { desc = "Toggle Blame File" })
