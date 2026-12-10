-- Move between Neovim windows, and on into the neighbouring kitty window when
-- there is no Neovim window in that direction. kitty passes the navigation keys
-- through only to windows with the IS_NVIM user var set; see kitty.conf.
local M = {}

local in_kitty = vim.env.KITTY_WINDOW_ID ~= nil
-- kitty only sets up its socket at startup, so an instance that reloaded the
-- config can pass the keys here without being able to take the hand-off.
local can_focus_kitty = vim.env.KITTY_LISTEN_ON ~= nil
local kitty_neighbor = { h = "left", j = "bottom", k = "top", l = "right" }

function M.navigate(direction)
	local win = vim.api.nvim_get_current_win()
	vim.cmd.wincmd(direction)
	if can_focus_kitty and vim.api.nvim_get_current_win() == win then
		vim.system({ "kitten", "@", "focus-window", "--match", "neighbor:" .. kitty_neighbor[direction] })
	end
end

if in_kitty then
	local function set_is_nvim(on)
		-- OSC 1337 SetUserVar: NAME=base64 sets the var, a bare NAME clears it.
		local var = on and ("IS_NVIM=" .. vim.base64.encode("1")) or "IS_NVIM"
		vim.api.nvim_ui_send("\27]1337;SetUserVar=" .. var .. "\7")
	end

	local group = vim.api.nvim_create_augroup("kitty_navigator", {})
	vim.api.nvim_create_autocmd({ "UIEnter", "VimResume" }, {
		group = group,
		callback = function()
			set_is_nvim(true)
		end,
	})
	vim.api.nvim_create_autocmd({ "VimLeavePre", "VimSuspend" }, {
		group = group,
		callback = function()
			set_is_nvim(false)
		end,
	})
end

return M
