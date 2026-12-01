-- X++ (AX2012) support for Neovim: reuse the C# filetype / tree-sitter parser.
-- Put this file in %LOCALAPPDATA%/nvim/plugin/ or, with lazy.nvim/LazyVim, lua/plugins/.

vim.filetype.add({ extension = { xpp = 'cs' } })

-- AX editor style: 4 spaces, CRLF files.
local group = vim.api.nvim_create_augroup('xpp', { clear = true })
vim.api.nvim_create_autocmd({ 'BufRead', 'BufNewFile' }, {
  group = group,
  pattern = '*.xpp',
  callback = function()
    vim.bo.expandtab = true
    vim.bo.shiftwidth = 4
    vim.bo.tabstop = 4
    vim.bo.fileformat = 'dos'
    vim.bo.commentstring = '// %s'
  end,
})

-- Highlight X++-only keywords the C# grammar doesn't know (works on top of tree-sitter too).
local keywords = [[\v\c<(ttsbegin|ttscommit|ttsabort|select|firstonly|firstonly10|firstonly100|firstonly1000|]]
  .. [[forupdate|nofetch|forcepessimisticlock|forceplaceholders|forceliterals|forcenestedloop|forceselectorder|]]
  .. [[crosscompany|validtimestate|exists|notexists|outer|join|where|order|group|by|asc|desc|index|hint|]]
  .. [[delete_from|update_recordset|insert_recordset|setting|changecompany|next|server|client|display|edit|]]
  .. [[pause|window|print|anytype|container|str|real|date|utcdatetime|int64|boolean)>]]
-- Window-local match, refreshed whenever a window shows a different buffer.
vim.api.nvim_create_autocmd({ 'BufWinEnter', 'WinEnter' }, {
  group = group,
  callback = function()
    if vim.w.xpp_match then pcall(vim.fn.matchdelete, vim.w.xpp_match); vim.w.xpp_match = nil end
    if vim.fn.expand('%:e'):lower() == 'xpp' then vim.w.xpp_match = vim.fn.matchadd('Keyword', keywords, 5) end
  end,
})

-- :XppBuild runs the folder build and loads errors/warnings into the quickfix list.
vim.api.nvim_create_user_command('XppBuild', function()
  local root = vim.fs.root(0, 'xppproj.json')
  if not root then return vim.notify('no xppproj.json found above this file', vim.log.levels.ERROR) end
  local out = vim.fn.system({ 'xppc', 'build', root })
  vim.fn.setqflist({}, 'r', { title = 'xppc build', lines = vim.split(out, '\r?\n', { trimempty = true }) })
  vim.cmd('copen')
end, {})

-- lazy.nvim / LazyVim spec: make sure the C# tree-sitter parser is installed.
-- (Ignored when this file is loaded from plugin/ instead; then run :TSInstall c_sharp once.)
return {
  { "nvim-treesitter/nvim-treesitter", opts = { ensure_installed = { "c_sharp" } } },
}
