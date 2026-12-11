use crate::cursor;
use crate::extractor::bracket_stack::BracketStack;
use crate::extractor::machine::{Machine, MachineState};
use crate::extractor::pre_processors::pre_processor::PreProcessor;
use crate::extractor::variant_machine::VariantMachine;
use crate::scanner::pre_process_input;
use bstr::ByteVec;

#[derive(Debug, Default)]
pub struct Haml;

impl PreProcessor for Haml {
    fn process(&self, content: &[u8]) -> Vec<u8> {
        let len = content.len();
        let mut result = content.to_vec();
        let mut cursor = cursor::Cursor::new(content);
        let mut bracket_stack = BracketStack::default();

        // Haml Comments: -#
        // https://haml.info/docs/yardoc/file.REFERENCE.html#ruby-evaluation
        //
        // > The hyphen followed immediately by the pound sign signifies a silent comment. Any text
        // > following this isn’t rendered in the resulting document at all.
        //
        // ```haml
        // %p foo
        // -# This is a comment
        // %p bar
        // ```
        //
        // > You can also nest text beneath a silent comment. None of this text will be rendered.
        //
        // ```haml
        // %p foo
        // -#
        //   This won't be displayed
        //     Nor will this
        //                    Nor will this.
        // %p bar
        // ```
        //
        // Ruby Evaluation
        // https://haml.info/docs/yardoc/file.REFERENCE.html#ruby-evaluation
        //
        // When any of the following characters are the first non-whitespace character on the line,
        // then the line is treated as Ruby code:
        //
        // - Inserting Ruby: =
        //   https://haml.info/docs/yardoc/file.REFERENCE.html#inserting_ruby
        //
        //   ```haml
        //   %p
        //     = ['hi', 'there', 'reader!'].join " "
        //     = "yo"
        //   ```
        //
        // - Running Ruby: -
        //   https://haml.info/docs/yardoc/file.REFERENCE.html#running-ruby--
        //
        //   ```haml
        //   - foo = "hello"
        //   - foo << " there"
        //   - foo << " you!"
        //   %p= foo
        //   ```
        //
        // - Whitespace Preservation: ~
        //   https://haml.info/docs/yardoc/file.REFERENCE.html#tilde
        //
        //   > ~ works just like =, except that it runs Haml::Helpers.preserve on its input.
        //
        //   ```haml
        //   ~ "Foo\n<pre>Bar\nBaz</pre>"
        //   ```
        //
        // Important note:
        //
        // > A line of Ruby code can be stretched over multiple lines as long as each line but the
        // > last ends with a comma.
        //
        // ```haml
        // - links = {:home => "/",
        //   :docs => "/docs",
        //   :about => "/about"}
        // ```
        //
        // Ruby Blocks:
        // https://haml.info/docs/yardoc/file.REFERENCE.html#ruby-blocks
        //
        // > Ruby blocks, like XHTML tags, don’t need to be explicitly closed in Haml. Rather,
        // > they’re automatically closed, based on indentation. A block begins whenever the
        // > indentation is increased after a Ruby evaluation command. It ends when the indentation
        // > decreases (as long as it’s not an else clause or something similar).
        //
        // ```haml
        // - (42...47).each do |i|
        //   %p= i
        // %p See, I can count!
        // ```
        //
        let mut last_newline_position = 0;

        while cursor.pos < len {
            match cursor.curr() {
                // Escape the next character
                b'\\' => {
                    cursor.advance_twice();
                    continue;
                }

                // Track the last newline position
                b'\n' => {
                    last_newline_position = cursor.pos;
                    cursor.advance();
                    continue;
                }

                // Skip HAML comments. `-#`
                b'-' if cursor.input[last_newline_position..cursor.pos]
                    .iter()
                    .all(u8::is_ascii_whitespace)
                    && matches!(cursor.next(), b'#') =>
                {
                    // Just consume the comment
                    let updated_last_newline_position =
                        self.skip_indented_block(&mut cursor, last_newline_position);

                    // Override the last known newline position
                    last_newline_position = updated_last_newline_position;
                }

                // Skip HTML comments. `/`
                b'/' if cursor.input[last_newline_position..cursor.pos]
                    .iter()
                    .all(u8::is_ascii_whitespace) =>
                {
                    // Just consume the comment
                    let updated_last_newline_position =
                        self.skip_indented_block(&mut cursor, last_newline_position);

                    // Override the last known newline position
                    last_newline_position = updated_last_newline_position;
                }

                // Ruby filter: `:ruby`
                //
                // The block indented below the filter is Ruby code. E.g.:
                //
                // ```haml
                // :ruby
                //   classes = "bg-[#f8f5ff] " \
                //             "min-w-[140px]"
                // %p{ class: classes }
                // ```
                b':' if cursor.input[last_newline_position..cursor.pos]
                    .iter()
                    .all(u8::is_ascii_whitespace)
                    && is_ruby_filter(&cursor.input[cursor.pos..]) =>
                {
                    let start = cursor.pos;
                    let end = self.skip_filter_block(&mut cursor);

                    let ruby_code = &cursor.input[start..end];

                    // Override the last known newline position
                    last_newline_position = end;

                    let replaced = pre_process_input(ruby_code.to_vec(), "rb");
                    result.replace_range(start..end, replaced);
                }

                // Ruby evaluation
                b'-' | b'=' | b'~'
                    if cursor.input[last_newline_position..cursor.pos]
                        .iter()
                        .all(u8::is_ascii_whitespace) =>
                {
                    let mut start = cursor.pos;
                    let end = self.skip_ruby_code(&mut cursor);

                    // Increment start with 1 character to skip the `=` or `-` character
                    start += 1;

                    let ruby_code = &cursor.input[start..end];

                    // Override the last known newline position
                    last_newline_position = end;

                    let replaced = pre_process_input(ruby_code.to_vec(), "rb");
                    result.replace_range(start..end, replaced);
                }

                // Only replace `.` with a space if it's not surrounded by numbers. E.g.:
                //
                // ```diff
                // - .flex.items-center
                // +  flex items-center
                // ```
                //
                // But with numbers, it's allowed:
                //
                // ```diff
                // - px-2.5
                // + px-2.5
                // ```
                b'.' => {
                    // Don't replace dots with spaces when inside of any type of brackets, because
                    // this could be part of arbitrary values. E.g.: `bg-[url(https://example.com)]`
                    //                                                                       ^
                    if !bracket_stack.is_empty() {
                        cursor.advance();
                        continue;
                    }

                    // If the dot is surrounded by digits, we want to keep it. E.g.: `px-2.5`
                    // EXCEPT if it's followed by a valid variant that happens to start with a
                    // digit.
                    // E.g.: `bg-red-500.2xl:flex`
                    //                 ^^^
                    if cursor.prev().is_ascii_digit() && cursor.next().is_ascii_digit() {
                        let mut next_cursor = cursor.clone();
                        next_cursor.advance();

                        let mut variant_machine = VariantMachine::default();
                        if let MachineState::Done(_) = variant_machine.next(&mut next_cursor) {
                            result[cursor.pos] = b' ';
                        }
                    } else {
                        result[cursor.pos] = b' ';
                    }
                }

                // Handle Ruby syntax with `%w[]` arrays embedded in Haml attribute hashes. E.g.:
                //
                // ```haml
                // %div{class: %w[bg-blue-500 w-10 h-10]}
                // ```
                //
                // A `%` that follows a value is not a percent literal. E.g.: the `50%w` in
                // `hit rate 50%w.`
                b'%' if matches!(cursor.next(), b'w' | b'W')
                    && !cursor.prev().is_ascii_alphanumeric()
                    && !matches!(cursor.prev(), b'_' | b')' | b']' | b'}') =>
                {
                    // Boundary characters
                    let (open, close) = match cursor.input.get(cursor.pos + 2) {
                        Some(b'[') => (b'[', b']'),
                        Some(b'(') => (b'(', b')'),
                        Some(b'{') => (b'{', b'}'),
                        Some(b'<') => (b'<', b'>'),

                        // Any other ASCII punctuation can be used as a custom delimiter
                        Some(&c) if c.is_ascii_punctuation() => (c, c),

                        // Everything else is not a valid delimiter
                        _ => {
                            cursor.advance();
                            continue;
                        }
                    };

                    result[cursor.pos] = b' '; // Replace `%`
                    cursor.advance();
                    result[cursor.pos] = b' '; // Replace `w`
                    cursor.advance();
                    result[cursor.pos] = b' '; // Replace the opening delimiter
                    cursor.advance();

                    // Paired delimiters can be nested as long as they are balanced. E.g.:
                    // `%w[foo[bar]baz]` produces a flat array.
                    let mut depth = 1_usize;

                    while cursor.pos < len {
                        match cursor.curr() {
                            // Skip escaped characters, unless the backslash is the delimiter
                            // itself
                            b'\\' if close != b'\\' => {
                                // Use backslash to embed spaces in the strings.
                                if cursor.next() == b' ' {
                                    result[cursor.pos] = b' ';
                                }

                                cursor.advance();
                            }

                            // Start of a nested delimiter pair
                            c if c == open && open != close => depth += 1,

                            // Closing delimiter
                            c if c == close => {
                                depth -= 1;

                                // End of the literal, replace the closing delimiter with a space
                                if depth == 0 {
                                    result[cursor.pos] = b' ';
                                    break;
                                }
                            }

                            // Everything else is valid content
                            _ => {}
                        }

                        cursor.advance();
                    }
                }

                // Replace following characters with spaces if they are not inside of brackets
                b'#' | b'=' if bracket_stack.is_empty() => {
                    result[cursor.pos] = b' ';
                }

                b'(' | b'[' | b'{' => {
                    // Replace first bracket with a space
                    if bracket_stack.is_empty() {
                        result[cursor.pos] = b' ';
                    }
                    bracket_stack.push(cursor.curr());
                }

                b')' | b']' | b'}' if !bracket_stack.is_empty() => {
                    bracket_stack.pop(cursor.curr());

                    // Replace closing bracket with a space
                    if bracket_stack.is_empty() {
                        result[cursor.pos] = b' ';
                    }
                }

                // Consume everything else
                _ => {}
            };

            cursor.advance();
        }

        result
    }
}

impl Haml {
    /// Skips a line of Ruby code, and the lines that it continues on: a line of Ruby code can be
    /// stretched over multiple lines as long as each line but the last ends with a comma.
    fn skip_ruby_code(&self, cursor: &mut cursor::Cursor) -> usize {
        let input = cursor.input;
        let len = input.len();
        let block_indentation_level = cursor.pos
            - input[..cursor.pos]
                .iter()
                .rposition(|&byte| byte == b'\n')
                .map_or(0, |i| i + 1);
        let mut continues = false;

        loop {
            let line_start = cursor.pos;
            while cursor.pos < len && cursor.curr() != b'\n' {
                cursor.advance();
            }

            continues = line_continues(&input[line_start..cursor.pos], continues);
            if !continues || cursor.pos >= len {
                return cursor.pos;
            }

            // A dedented line that starts like a line of Haml is not part of the Ruby code. E.g.: a
            // tag after a filter whose content ends in a comma, like `- Apples,` in `:markdown`.
            let next_line = cursor.pos + 1;
            let indentation = input[next_line..]
                .iter()
                .take_while(|&&byte| byte == b' ' || byte == b'\t')
                .count();
            if indentation < block_indentation_level
                && matches!(
                    input.get(next_line + indentation),
                    Some(b'%' | b'.' | b'#' | b'-' | b'=' | b'~' | b'/' | b':')
                )
            {
                return cursor.pos;
            }

            cursor.advance();
        }
    }

    /// Skips a filter line and the block indented below it, and returns the end of the block's last
    /// line. Blank lines inside the block do not end it.
    fn skip_filter_block(&self, cursor: &mut cursor::Cursor) -> usize {
        let input = cursor.input;
        let filter_indentation_level = cursor.pos
            - input[..cursor.pos]
                .iter()
                .rposition(|&byte| byte == b'\n')
                .map_or(0, |i| i + 1);

        let mut end = input[cursor.pos..]
            .iter()
            .position(|&byte| byte == b'\n')
            .map_or(input.len(), |i| cursor.pos + i);
        let mut line_start = end + 1;

        for line in input
            .get(line_start..)
            .unwrap_or_default()
            .split(|&byte| byte == b'\n')
        {
            if !line.iter().all(u8::is_ascii_whitespace) {
                let indentation = line
                    .iter()
                    .take_while(|&&byte| byte == b' ' || byte == b'\t')
                    .count();
                if indentation <= filter_indentation_level {
                    break;
                }

                end = line_start + line.len();
            }

            line_start += line.len() + 1;
        }

        cursor.move_to(end);
        end
    }

    fn skip_indented_block(
        &self,
        cursor: &mut cursor::Cursor,
        last_known_newline_position: usize,
    ) -> usize {
        let len = cursor.input.len();

        // Special case: if the first character of the block is `=`, then newlines are only allowed
        // _if_ the last character of the previous line is a comma `,`.
        //
        // https://haml.info/docs/yardoc/file.REFERENCE.html#inserting_ruby
        //
        // > A line of Ruby code can be stretched over multiple lines as long as each line but the
        // > last ends with a comma. For example:
        //
        // ```haml
        // = link_to_remote "Add to cart",
        //     :url => { :action => "add", :id => product.id },
        //     :update => { :success => "cart", :failure => "error" }
        // ```
        let evaluation_type = cursor.curr();

        let block_indentation_level = cursor
            .pos
            .saturating_sub(last_known_newline_position)
            .saturating_sub(1); /* The newline itself */

        let mut last_newline_position = last_known_newline_position;

        // Consume until the end of the line first
        while cursor.pos < len && cursor.curr() != b'\n' {
            cursor.advance();
        }

        // Block is already done, aka just a line
        if evaluation_type == b'=' && cursor.prev() != b',' {
            return cursor.pos;
        }

        'outer: while cursor.pos < len {
            match cursor.curr() {
                // Escape the next character
                b'\\' => {
                    cursor.advance_twice();
                    continue;
                }

                // Track the last newline position
                b'\n' => {
                    last_newline_position = cursor.pos;

                    // We are done with this block
                    if evaluation_type == b'=' && cursor.prev() != b',' {
                        break;
                    }

                    cursor.advance();
                    continue;
                }

                // Skip whitespace and compute the indentation level
                x if x.is_ascii_whitespace() => {
                    // Find first non-whitespace character
                    while cursor.pos < len && cursor.curr().is_ascii_whitespace() {
                        if cursor.curr() == b'\n' {
                            last_newline_position = cursor.pos;

                            if evaluation_type == b'=' && cursor.prev() != b',' {
                                // We are done with this block
                                break 'outer;
                            }
                        }

                        cursor.advance();
                    }

                    let indentation = cursor
                        .pos
                        .saturating_sub(last_newline_position)
                        .saturating_sub(1); /* The newline itself */
                    if indentation < block_indentation_level {
                        // We are done with this block
                        break;
                    }
                }

                // Not whitespace, end of block
                _ => break,
            };

            cursor.advance();
        }

        // We didn't find a newline, we reached the end of the input
        if last_known_newline_position == last_newline_position {
            return cursor.pos;
        }

        // Move the cursor to the last newline position
        cursor.move_to(last_newline_position);

        last_newline_position
    }
}

/// Whether the input starts with a `:ruby` filter line.
fn is_ruby_filter(input: &[u8]) -> bool {
    let Some(rest) = input.strip_prefix(b":ruby") else {
        return false;
    };

    rest.iter()
        .take_while(|&&byte| byte != b'\n')
        .all(u8::is_ascii_whitespace)
}

/// Whether a line of Ruby code continues on the next line, which Haml does when it ends with a
/// comma. A blank line keeps the `previous` line's answer. Mirrors Haml's `is_ruby_multiline?`:
/// trailing whitespace is ignored, and the character literals `?,` and `?\,` are not continuations.
fn line_continues(line: &[u8], previous: bool) -> bool {
    let Some(last) = line.iter().rposition(|byte| !byte.is_ascii_whitespace()) else {
        return previous;
    };

    if line[last] != b',' {
        return false;
    }

    let before = |offset: usize| last.checked_sub(offset).map(|i| line[i]);
    let is_word = |byte: u8| byte.is_ascii_alphanumeric() || byte == b'_';

    match (before(2), before(1)) {
        // `?,` is a character literal, unless it ends a method name like `x?,`
        (prev, Some(b'?')) => prev.is_some_and(is_word),
        // `?\,` is a character literal
        (Some(b'?'), Some(b'\\')) => false,
        _ => true,
    }
}

#[cfg(test)]
mod tests {
    use super::Haml;
    use crate::extractor::pre_processors::pre_processor::PreProcessor;
    use pretty_assertions::assert_eq;

    #[test]
    fn test_haml_pre_processor() {
        for (input, expected) in [
            // Element with classes
            (
                "%body.flex.flex-col.items-center.justify-center",
                "%body flex flex-col items-center justify-center",
            ),
            // Plain element
            (
                ".text-slate-500.xl:text-gray-500",
                " text-slate-500 xl:text-gray-500",
            ),
            // Element with hash attributes
            (
                ".text-black.xl:text-red-500{ data: { tailwind: 'css' } }",
                " text-black xl:text-red-500  data: { tailwind: 'css' }  ",
            ),
            // Element with a boolean attribute
            (
                ".text-green-500.xl:text-blue-500(data-sidebar)",
                " text-green-500 xl:text-blue-500 data-sidebar ",
            ),
            // Element with interpreted content
            (
                ".text-yellow-500.xl:text-purple-500= 'Element with interpreted content'",
                " text-yellow-500 xl:text-purple-500  'Element with interpreted content'",
            ),
            // Element with a hash at the end and an extra class.
            (
                ".text-orange-500.xl:text-pink-500{ class: 'bg-slate-100' }",
                " text-orange-500 xl:text-pink-500  class: 'bg-slate-100'  ",
            ),
            // Object reference
            (
                ".text-teal-500.xl:text-indigo-500[@user, :greeting]",
                " text-teal-500 xl:text-indigo-500 @user, :greeting ",
            ),
            // Element with an ID
            (
                ".text-lime-500.xl:text-emerald-500#root",
                " text-lime-500 xl:text-emerald-500 root",
            ),
            // Dots in strings in HTML attributes stay as-is
            (r#"<div id="px-2.5"></div>"#, r#"<div id "px-2.5"></div>"#),
        ] {
            Haml::test(input, expected);
        }
    }

    #[test]
    fn test_strings_only_occur_when_nested() {
        let input = r#"
            %p.mt-2.text-xl
              The quote in the next word, can't be the start of a string

            %h3.mt-24.text-center.text-4xl.font-bold.italic
              The classes above should be extracted
        "#;

        Haml::test_extract_contains(
            input,
            vec![
                // First paragraph
                "mt-2",
                "text-xl",
                // second paragraph
                "mt-24",
                "text-center",
                "text-4xl",
                "font-bold",
                "italic",
            ],
        );
    }

    // https://github.com/tailwindlabs/tailwindcss/issues/20386
    #[test]
    fn test_embedded_ruby_percent_w_delimiters() {
        for (input, expected) in [
            // %w[…] in an attribute hash
            (
                "%div{class: %w[flex px-2.5]}",
                "%div class:    flex px-2.5  ",
            ),
            // %w<…>
            (
                "%div{class: %w<flex px-2.5>}",
                "%div class:    flex px-2.5  ",
            ),
            // Nested `<…>` does not end the literal
            (
                "%div{class: %w<flex <nested> px-2.5>}",
                "%div class:    flex <nested> px-2.5  ",
            ),
            // Custom delimiters
            (
                "%div{class: %w|flex px-2.5|}",
                "%div class:    flex px-2.5  ",
            ),
            (
                "%div{class: %W!flex px-2.5!}",
                "%div class:    flex px-2.5  ",
            ),
            (
                "%div{class: %w#text-sm leading-6#}",
                "%div class:    text-sm leading-6  ",
            ),
            (
                "%div{class: %w=italic tracking-wide=}",
                "%div class:    italic tracking-wide  ",
            ),
            // Nested paired delimiters stay balanced inside the literal
            (
                "%div{class: %w[content-['[hello]'] p-4]}",
                "%div class:    content-['[hello]'] p-4  ",
            ),
            // Escaped spaces embed a space in a single array element
            (
                r#"%div{class: %w[foo\ bar baz-1]}"#,
                r#"%div class:    foo  bar baz-1  "#,
            ),
            // A `%` that follows a value is not a percent literal
            ("%p hit rate 50%w.", "%p hit rate 50%w "),
        ] {
            Haml::test(input, expected);
        }

        let input = r#"
            %div{class: %w[bg-blue-500 w-10 h-10]}
            %div{class: %w<flex px-2.5>}
            %div{class: %w|underline font-bold|}
            - classes = %w<mt-4 grid>
        "#;

        Haml::test_extract_contains(
            input,
            vec![
                "bg-blue-500",
                "w-10",
                "h-10",
                "flex",
                "px-2.5",
                "underline",
                "font-bold",
                "mt-4",
                "grid",
            ],
        );
    }

    // https://github.com/tailwindlabs/tailwindcss/pull/17051#issuecomment-2711181352
    #[test]
    fn test_haml_full_file_17051() {
        let actual = Haml::extract_annotated(include_bytes!("./test-fixtures/haml/src-17051.haml"));
        let expected = include_str!("./test-fixtures/haml/dst-17051.haml");

        assert_eq!(actual.replace("\r\n", "\n"), expected.replace("\r\n", "\n"));
    }

    // https://github.com/tailwindlabs/tailwindcss/issues/17813
    #[test]
    fn test_haml_full_file_17813() {
        let actual = Haml::extract_annotated(include_bytes!("./test-fixtures/haml/src-17813.haml"));
        let expected = include_str!("./test-fixtures/haml/dst-17813.haml");

        assert_eq!(actual.replace("\r\n", "\n"), expected.replace("\r\n", "\n"));
    }

    #[test]
    fn test_arbitrary_code_followed_by_classes() {
        let input = r#"
            %p
              = i < 3
              .flex.items-center
        "#;
        Haml::test_extract_contains(input, vec!["flex", "items-center"]);
    }

    #[test]
    fn test_multi_line_ruby() {
        let input = r#"
            = render("card",
              title: "Hello",
              class: "bg-[#f8f5ff] min-w-[140px]")
            - links = link_to("Home", root_path,
              class: "text-[#0b3fa8] w-[240px]")
            - items.each do |item|
              %p.flex= item
            -# A comment that ends with a comma,
            %p.px-2.5.text-center
        "#;

        Haml::test_extract_contains(
            input,
            vec![
                "bg-[#f8f5ff]",
                "min-w-[140px]",
                "text-[#0b3fa8]",
                "w-[240px]",
                "flex",
                "px-2.5",
                "text-center",
            ],
        );
    }

    #[test]
    fn test_multi_line_ruby_with_crlf_line_endings() {
        let input = "= render(\"card\",\r\n  class: \"bg-[#f8f5ff] min-w-[140px]\")\r\n- links = link_to(\"Home\", root_path,\r\n  class: \"text-[#0b3fa8] w-[240px]\")\r\n%p.px-2.5.text-center\r\n";

        Haml::test_extract_contains(
            input,
            vec![
                "bg-[#f8f5ff]",
                "min-w-[140px]",
                "text-[#0b3fa8]",
                "w-[240px]",
                "px-2.5",
                "text-center",
            ],
        );
    }

    #[test]
    fn test_multi_line_ruby_with_trailing_whitespace() {
        let input = "= render(\"card\",  \n  class: \"bg-[#f8f5ff] min-w-[140px]\")\n%p.px-2.5.text-center\n";

        Haml::test_extract_contains(
            input,
            vec!["bg-[#f8f5ff]", "min-w-[140px]", "px-2.5", "text-center"],
        );
    }

    #[test]
    fn test_ruby_comma_character_literal_is_not_a_continuation() {
        let input = r#"
            - separator = ?,
            %div.flex.items-center
            - escaped = ?\,
            %p.px-2.5.text-center
        "#;

        Haml::test_extract_contains(input, vec!["flex", "items-center", "px-2.5", "text-center"]);
    }

    #[test]
    fn test_multi_line_ruby_at_end_of_input() {
        let input = "= render(\"card\",\n  class: \"bg-[#f8f5ff] min-w-[140px]\")";

        Haml::test_extract_contains(input, vec!["bg-[#f8f5ff]", "min-w-[140px]"]);
    }

    #[test]
    fn test_multi_line_ruby_across_blank_lines() {
        let input = "= render(\"card\",\n\n  class: \"bg-[#f8f5ff] min-w-[140px]\")\n- links = link_to(\"Home\", root_path,\n  \n  class: \"text-[#0b3fa8] w-[240px]\")\n%p.px-2.5.text-center\n";

        Haml::test_extract_contains(
            input,
            vec![
                "bg-[#f8f5ff]",
                "min-w-[140px]",
                "text-[#0b3fa8]",
                "w-[240px]",
                "px-2.5",
                "text-center",
            ],
        );
    }

    #[test]
    fn test_unfinished_multi_line_ruby_ending_in_a_backslash() {
        for input in [
            "= render(\"card\",\n  class\\",
            "- render(\"card\",\n  class\\",
        ] {
            Haml::test_extract_contains(input, vec![]);
        }
    }

    #[test]
    fn test_many_blank_lines_inside_multi_line_ruby() {
        let input = format!(
            "= render(\"card\",\n{}  class: \"bg-[#f8f5ff]\")\n%p.px-2.5.text-center\n",
            "\n".repeat(100_000)
        );

        Haml::test_extract_contains(&input, vec!["bg-[#f8f5ff]", "px-2.5", "text-center"]);
    }

    #[test]
    fn test_dedented_multi_line_ruby() {
        let input = r#"
            %div
              %div
                = render "card",
              class: "bg-[#f8f5ff] min-w-[140px]"
                - links = link_to("Home", root_path,
              class: "text-[#0b3fa8] w-[240px]")
            %p.px-2.5.text-center
        "#;

        Haml::test_extract_contains(
            input,
            vec![
                "bg-[#f8f5ff]",
                "min-w-[140px]",
                "text-[#0b3fa8]",
                "w-[240px]",
                "px-2.5",
                "text-center",
            ],
        );
    }

    #[test]
    fn test_dedented_haml_after_a_filter_line_ending_in_a_comma() {
        let input = r#"
            :markdown
              - Apples,
              - Oranges,
            %p.px-2.5.text-center
        "#;

        Haml::test_extract_contains(input, vec!["px-2.5", "text-center"]);
    }

    #[test]
    fn test_ruby_filter() {
        let input = r#"
            :ruby
              phrase_class = "duration-[420ms] ease-[cubic-bezier(.16,1,.3,1)] " \
                             "data-[state=next]:opacity-0"

              tab_class = "[&.current]:bg-[#f8f5ff] min-w-[140px]"
            %p.px-2.5.text-center{ class: tab_class }
        "#;

        Haml::test_extract_contains(
            input,
            vec![
                "duration-[420ms]",
                "ease-[cubic-bezier(.16,1,.3,1)]",
                "data-[state=next]:opacity-0",
                "[&.current]:bg-[#f8f5ff]",
                "min-w-[140px]",
                "px-2.5",
                "text-center",
            ],
        );
    }

    #[test]
    fn test_nested_ruby_filter() {
        for input in [
            r#"
            %div
              :ruby
                classes = "bg-[#f8f5ff]"
              %p.px-2.5.text-center
            %p.flex.items-center
            "#,
            // Indented with tabs
            "%div\n\t:ruby\n\t\tclasses = \"bg-[#f8f5ff]\"\n\t%p.px-2.5.text-center\n%p.flex.items-center\n",
        ] {
            Haml::test_extract_contains(
                input,
                vec![
                    "bg-[#f8f5ff]",
                    "px-2.5",
                    "text-center",
                    "flex",
                    "items-center",
                ],
            );
        }
    }

    #[test]
    fn test_ruby_filter_with_crlf_line_endings_at_end_of_input() {
        let input = ":ruby \r\n  classes = \"bg-[#f8f5ff] \" \\\r\n            \"min-w-[140px]\"";

        Haml::test_extract_contains(input, vec!["bg-[#f8f5ff]", "min-w-[140px]"]);
    }

    // https://github.com/tailwindlabs/tailwindcss/issues/17379#issuecomment-2910108646
    #[test]
    fn test_crash_missing_newline() {
        // The empty `""` will introduce a newline
        let good = ["- index = 0", "- index += 1", ""].join("\n");
        Haml::test_extract_contains(&good, vec!["index"]);

        // This used to crash before the fix
        let bad = ["- index = 0", "- index += 1"].join("\n");
        Haml::test_extract_contains(&bad, vec!["index"]);
    }
}
