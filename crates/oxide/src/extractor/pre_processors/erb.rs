use crate::extractor::pre_processors::pre_processor::PreProcessor;
use crate::extractor::pre_processors::ruby::Ruby;
use bstr::ByteSlice;

#[derive(Debug, Default)]
pub struct Erb;

impl PreProcessor for Erb {
    /// Only the code inside of `<% … %>` is Ruby. Everything around it is a template, where a `#`
    /// doesn't start a comment and a `'` doesn't start a string.
    ///
    /// E.g.: `<p>Don't</p> Order #<%= order.id %> <span class="flex">&#10003;</span>`
    fn process(&self, content: &[u8]) -> Vec<u8> {
        let mut result = Vec::with_capacity(content.len());
        let mut rest = content;

        while let Some(start) = rest.find(b"<%") {
            // The `%` is part of the Ruby code, because the Ruby pre processor uses it to detect
            // strict locals: `<%# locals: … %>`
            let (template, code) = rest.split_at(start + 1);
            let end = code[1..].find(b"%>").map_or(code.len(), |idx| idx + 1);
            let (code, remaining) = code.split_at(end);

            result.extend_from_slice(template);
            result.extend(Ruby.process(code));
            rest = remaining;
        }

        result.extend_from_slice(rest);
        result
    }
}

#[cfg(test)]
mod tests {
    use super::Erb;
    use crate::extractor::pre_processors::pre_processor::PreProcessor;

    #[test]
    fn test_erb_pre_processor() {
        for (input, expected) in [
            // A `#` in the template is not a comment
            (
                r#"<h1>Order #<%= order.id %> <span class="font-bold">Paid</span></h1>"#,
                r#"<h1>Order #<%= order.id %> <span class="font-bold">Paid</span></h1>"#,
            ),
            (
                r#"<span>&#10003;</span><span class="ml-2">Done</span>"#,
                r#"<span>&#10003;</span><span class="ml-2">Done</span>"#,
            ),
            // A `'` in the template is not the start of a string
            (
                r#"<p>Don't</p><%= link_to 'Home', '#', class: 'flex' %>"#,
                r#"<p>Don't</p><%= link_to 'Home', '#', class: 'flex' %>"#,
            ),
            // Strict locals
            (
                r#"<%# locals: (css: "text-amber-600") %>"#,
                r#"<%# locals: (css: "text-amber-600") %>"#,
            ),
            // The code inside of `<% … %>` is still Ruby
            (
                r#"<p class="<%= %w[flex px-2.5] %>">#1</p>"#,
                r#"<p class="<%= %w flex px-2.5  %>">#1</p>"#,
            ),
            (
                "<%\n  # flex\n  x = 'p-4' # block\n%>",
                "<%\n        \n  x = 'p-4'        \n%>",
            ),
            // Unclosed or empty tags
            ("<% # flex", "<%       "),
            ("a #1 <%", "a #1 <%"),
            ("<%%>#1", "<%%>#1"),
        ] {
            Erb::test(input, expected);
        }
    }

    #[test]
    fn test_extract_classes_next_to_a_hash() {
        let input = r##"
            <h1>Order #<%= order.id %> <span class="font-bold">Paid</span></h1>
            <p>Don't have one? <%= link_to 'Sign up', '#', class: 'text-blue-500' %></p>
            <p>&#10003; <span class="ml-2">Done</span></p>
        "##;

        Erb::test_extract_contains(input, vec!["font-bold", "text-blue-500", "ml-2"]);
    }
}
