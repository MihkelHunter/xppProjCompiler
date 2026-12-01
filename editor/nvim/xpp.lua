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
-- Drawn per visible line with ephemeral extmarks (not matchadd, which would also paint inside
-- comments and strings). Matches inside a comment/string tree-sitter node are skipped.
local regex = vim.regex(keywords)
local ns = vim.api.nvim_create_namespace('xpp_keywords')

local function in_comment_or_string(buf, row, col, line)
  local ok, node = pcall(vim.treesitter.get_node, { bufnr = buf, pos = { row, col }, ignore_injections = true })
  if ok and node then
    while node do
      local t = node:type()
      if t:find('comment') or t:find('string') or t == 'character_literal' then return true end
      node = node:parent()
    end
    return false
  end
  -- No tree-sitter: at least skip line comments.
  local slashes = line:find('//', 1, true)
  return slashes ~= nil and slashes <= col
end

vim.api.nvim_set_decoration_provider(ns, {
  on_win = function(_, _, buf, toprow, botrow)
    if not vim.api.nvim_buf_get_name(buf):lower():match('%.xpp$') then return false end
    local ok, parser = pcall(vim.treesitter.get_parser, buf, nil, { error = false })
    if ok and parser then pcall(parser.parse, parser, { toprow, botrow + 1 }) end
  end,
  on_line = function(_, _, buf, row)
    local line = vim.api.nvim_buf_get_lines(buf, row, row + 1, false)[1]
    if not line then return end
    local col = 0
    while col < #line do
      local s, e = regex:match_line(buf, row, col)
      if not s then break end
      s, e = s + col, e + col
      if not in_comment_or_string(buf, row, s, line) then
        vim.api.nvim_buf_set_extmark(buf, ns, row, s, {
          end_col = e, hl_group = 'Keyword', priority = 110, ephemeral = true,
        })
      end
      col = e > s and e or s + 1
    end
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
