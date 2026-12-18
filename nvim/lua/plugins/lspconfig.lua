-- Display inline hints when the attached language server supports them.
vim.api.nvim_create_autocmd("LspAttach", {
	group = vim.api.nvim_create_augroup("lsp_inlay_hints", { clear = true }),
	callback = function(event)
		local client = vim.lsp.get_client_by_id(event.data.client_id)
		if client and client:supports_method("textDocument/inlayHint", event.buf) then
			vim.lsp.inlay_hint.enable(true, { bufnr = event.buf })
		end
	end,
})

-- Lua
vim.lsp.config("lua_ls", {
	settings = {
		Lua = {
			diagnostics = {
				globals = { "vim" },
			},
		},
	},
})
vim.lsp.enable("lua_ls")

-- Peanutbutter
vim.lsp.config("peanutbutter", {
	cmd = { "peanutbutter", "lsp" },
	filetypes = { "markdown" },
	root_markers = {
		".peanutbutter.toml",
		"peanutbutter.toml",
		"_peanutbutter.toml",
	},
	workspace_required = true,
})
vim.lsp.enable("peanutbutter")

-- Go
vim.lsp.config("gopls", {
	settings = {
		gopls = {
			hints = {
				assignVariableTypes = true,
				compositeLiteralFields = true,
				compositeLiteralTypes = true,
				constantValues = true,
				functionTypeParameters = true,
				parameterNames = true,
				rangeVariableTypes = true,
			},
		},
	},
})
vim.lsp.enable("gopls")

-- golangci-lint, through a small language server that runs it when a file is
-- saved. Like the TypeScript linters, it attaches only in projects with a
-- golangci-lint config, so it doesn't repeat gopls' own checks everywhere.
-- (lspconfig would also accept go.mod or .git; a list here replaces its list.)
vim.lsp.config("golangci_lint_ls", {
	root_markers = { ".golangci.yml", ".golangci.yaml", ".golangci.toml", ".golangci.json" },
	workspace_required = true,
})
vim.lsp.enable("golangci_lint_ls")

-- Rust
vim.lsp.config("rust_analyzer", {
	settings = {
		["rust-analyzer"] = {
			inlayHints = {
				typeHints = {
					enable = true,
				},
				parameterHints = {
					enable = true,
				},
				chainingHints = {
					enable = true,
				},
			},
		},
	},
})
vim.lsp.enable("rust_analyzer")
-- Rust needs some shorthand commands for build etc.
vim.api.nvim_create_autocmd("FileType", {
	group = vim.api.nvim_create_augroup("rust_keymaps", { clear = true }),
	pattern = "rust",
	callback = function(event)
		vim.keymap.set("n", "<leader>cb", "<cmd>!cargo build --all-targets<CR>", {
			buffer = event.buf,
			desc = "Cargo Build",
		})
	end,
})

-- Python
vim.lsp.config("ty", {
	settings = {
		ty = {
			inlayHints = {
				variableTypes = true,
				callArgumentNames = true,
			},
		},
	},
})
vim.lsp.enable("ty")

-- TypeScript / JavaScript
-- vtsls reads the same settings under each language's name, so share one table.
local ts_settings = {
	-- Update imports when a file is renamed or moved, without asking first.
	-- mini.files tells vtsls about both (see plugins/mini/files.lua).
	updateImportsOnFileMove = { enabled = "always" },
	inlayHints = {
		-- 'literals' labels only arguments like f(true, 5), not f(user, count).
		parameterNames = { enabled = "literals" },
		parameterTypes = { enabled = true },
		variableTypes = { enabled = true },
		propertyDeclarationTypes = { enabled = true },
		functionLikeReturnTypes = { enabled = true },
		enumMemberValues = { enabled = true },
	},
}
vim.lsp.config("vtsls", {
	settings = {
		typescript = ts_settings,
		javascript = ts_settings,
		vtsls = {
			-- Use the project's own TypeScript from node_modules when it has one,
			-- so the editor reports the same errors as the project's `tsc`.
			autoUseWorkspaceTsdk = true,
		},
	},
})
vim.lsp.enable("vtsls")

-- Linters. Each should attach only in projects with its own config file
-- (eslint.config.js or .eslintrc*, and .oxlintrc.json), so neither runs uninvited.
-- They add :LspEslintFixAll and :LspOxlintFixAll to the buffers they attach to.
-- ESLint's lspconfig already requires a project root. oxlint's passes an empty
-- root when it finds no config, and Neovim would start it anyway, so require one.
vim.lsp.config("oxlint", { workspace_required = true })
vim.lsp.enable({ "eslint", "oxlint" })

-- TypeScript keymaps, set only in buffers where vtsls attaches.
vim.api.nvim_create_autocmd("LspAttach", {
	group = vim.api.nvim_create_augroup("typescript_keymaps", { clear = true }),
	callback = function(event)
		local client = vim.lsp.get_client_by_id(event.data.client_id)
		if not client or client.name ~= "vtsls" then
			return
		end

		-- Run the one code action of this kind and apply it, without a menu.
		-- `only` picks the kind; the protocol requires a diagnostics list, even empty.
		-- Kinds match by prefix, so 'source.addMissingImports' also matches vtsls'
		-- 'source.addMissingImports.ts'.
		local source_action = function(kind)
			return function()
				vim.lsp.buf.code_action({ apply = true, context = { only = { kind }, diagnostics = {} } })
			end
		end

		-- Jump to the implementation in a library's .js/.ts source, rather than its
		-- .d.ts type declarations. This replaces 'declaration', which tsserver lacks.
		local go_to_source_definition = function()
			local params = vim.lsp.util.make_position_params(0, client.offset_encoding)
			client:request("workspace/executeCommand", {
				command = "typescript.goToSourceDefinition",
				arguments = { params.textDocument.uri, params.position },
			}, function(err, locations)
				if err then
					vim.notify(err.message, vim.log.levels.ERROR)
				elseif not locations or #locations == 0 then
					vim.notify("No source definition found", vim.log.levels.INFO)
				elseif #locations == 1 then
					vim.lsp.util.show_document(locations[1], client.offset_encoding, { focus = true })
				else
					-- Several candidates (e.g. overloads): list them in the quickfix window.
					local items = vim.lsp.util.locations_to_items(locations, client.offset_encoding)
					vim.fn.setqflist({}, " ", { title = "Source definitions", items = items })
					vim.cmd.copen()
				end
			end, event.buf)
		end

		local map = function(lhs, rhs, desc)
			vim.keymap.set("n", lhs, rhs, { buffer = event.buf, desc = desc })
		end
		map("<leader>gD", go_to_source_definition, "Go to source definition")
		map("<leader>co", source_action("source.organizeImports"), "Organize imports")
		map("<leader>ci", source_action("source.addMissingImports"), "Add missing imports")
		map("<leader>cu", source_action("source.removeUnusedImports"), "Remove unused imports")
	end,
})

-- Helm
vim.lsp.config("helm_ls", {
	settings = {
		["helm-ls"] = {
			yamlls = {
				path = "yaml-language-server",
			},
		},
	},
})
vim.filetype.add({
	pattern = {
		[".*/templates/.*%.yaml"] = function(_, bufnr)
			if vim.fs.root(bufnr, { "Chart.yaml" }) then
				return "helm"
			end
			return "yaml"
		end,
		[".*/templates/.*%.yml"] = function(_, bufnr)
			if vim.fs.root(bufnr, { "Chart.yaml" }) then
				return "helm"
			end
			return "yaml"
		end,
		[".*/values%.yaml"] = function(_, bufnr)
			if vim.fs.root(bufnr, { "Chart.yaml" }) then
				return "yaml.helm-values"
			end
			return "yaml"
		end,
		[".*/values%.yml"] = function(_, bufnr)
			if vim.fs.root(bufnr, { "Chart.yaml" }) then
				return "yaml.helm-values"
			end
			return "yaml"
		end,
		-- Per-environment values overrides, e.g. values-prod.yaml or environments/prod.yaml
		[".*/values%-.*%.ya?ml"] = function(_, bufnr)
			if vim.fs.root(bufnr, { "Chart.yaml" }) then
				return "yaml.helm-values"
			end
			return "yaml"
		end,
		[".*/environments/.*%.ya?ml"] = function(_, bufnr)
			if vim.fs.root(bufnr, { "Chart.yaml" }) then
				return "yaml.helm-values"
			end
			return "yaml"
		end,
		[".*/templates/.*%.tpl"] = function(_, bufnr)
			if vim.fs.root(bufnr, { "Chart.yaml" }) then
				return "helm"
			end
		end,
	},
})
vim.lsp.enable("helm_ls")

-- YAML
-- lspconfig also attaches yamlls to 'yaml.helm-values', which the patterns above
-- give to a chart's values files. helm_ls already handles those, running its own
-- yaml-language-server inside, so leave them out. Helm templates use the 'helm'
-- filetype, which yamlls never claims. yamlls picks schemas from schemastore.org
-- by file name (GitHub workflows, docker-compose, Chart.yaml and so on).
vim.lsp.config("yamlls", {
	filetypes = { "yaml", "yaml.docker-compose", "yaml.gitlab" },
})
vim.lsp.enable("yamlls")

-- Markdown: links, headings and references. Runs alongside peanutbutter, which
-- only attaches in snippet folders.
vim.lsp.enable("marksman")

-- TOML: validation and completion, with schemas for files like Cargo.toml and
-- pyproject.toml. conform also uses tombi to format TOML.
vim.lsp.enable("tombi")

-- Shell: bashls runs shellcheck itself and shows its warnings as diagnostics.
-- It finds shellcheck on PATH, where Mason puts its tools for Neovim.
vim.lsp.enable("bashls")

-- Keymaps
local map = vim.keymap.set

-- We require telescope builtin here, to send lsp items to telescope instead of quickfix list
local telescope_builtin = require("telescope.builtin")

-- Navigation
map("n", "<leader>gd", telescope_builtin.lsp_definitions, { desc = "Go to definition" })
map("n", "<leader>gD", vim.lsp.buf.declaration, { desc = "Go to declaration" })
map("n", "<leader>gi", telescope_builtin.lsp_implementations, { desc = "Go to implementation" })
map("n", "<leader>gc", telescope_builtin.lsp_incoming_calls, { desc = "Go to incoming calls" })
map("n", "<leader>gC", telescope_builtin.lsp_outgoing_calls, { desc = "Go to outgoing calls" })
map("n", "<leader>gt", telescope_builtin.lsp_type_definitions, { desc = "Go to type definition" })
map("n", "<leader>gr", telescope_builtin.lsp_references, { desc = "Find references" })
map("n", "<leader>gs", telescope_builtin.lsp_document_symbols, { desc = "Show symbols in current buffer" })
map("n", "<leader>gS", telescope_builtin.lsp_dynamic_workspace_symbols, { desc = "Show dynamic workspace symbols" })

-- Code actions
map("n", "<leader>cr", vim.lsp.buf.rename, { desc = "Code rename" })
map("n", "<leader>ce", vim.lsp.codelens.run, { desc = "Code lens" })
map("n", "<leader>cd", telescope_builtin.diagnostics, { desc = "Diagnostics" })
map({ "n", "x" }, "<leader>ca", vim.lsp.buf.code_action, { desc = "Code actions" })

-- Save code without formatting it
vim.api.nvim_create_user_command("WriteNoFormat", function()
	-- Bypass format-on-save autocmds when you need to persist the buffer as-is.
	vim.cmd("noautocmd write")
end, { desc = "Write current file without formatting" })
map("n", "<leader>cW", "<cmd>WriteNoFormat<CR>", { desc = "Write without formatting" })

-- Documentation
map("n", "<leader>gh", vim.lsp.buf.hover, { desc = "Hover documentation" })
