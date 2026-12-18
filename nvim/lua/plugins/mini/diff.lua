local MiniDiff = require("mini.diff")

MiniDiff.setup()

-- Shows every change in the buffer inline: added lines highlighted, deleted
-- lines as virtual lines, and changed lines next to their old version.
vim.keymap.set("n", "<leader>Gd", function()
	MiniDiff.toggle_overlay()
end, { desc = "Toggle Inline Diff" })
