vim.keymap.set("n", "<leader>cm", function()
	require("mermaid_preview").open()
end, { buffer = 0, desc = "Mermaid preview" })
