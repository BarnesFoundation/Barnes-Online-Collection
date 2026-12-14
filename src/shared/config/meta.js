/** Static values used for the metadata fields of the Collection Site. Adjusting these will reflect on both the frontend
 * as well as backend, since the backend uses it for some templating engine when a page is navigated to directly
 */
const metaTitle = "Barnes Collection Online";

module.exports = {
  metaTitle,
  metaPlaceName: "Barnes Foundation",
  metaDescription:
    "The Barnes Foundation in Philadelphia is home to one of the world's greatest collections of impressionist, post-impressionist and early modern paintings.",

  metaImage:
    "https://s3.amazonaws.com/barnes-image-repository/images/5003_92ad85ffeb13d697_n.jpg",
  defaultTitleURL: "barnes-collection-object",

  // The server templates these into the 404 shell and NotFound sets the same pair through
  // react-helmet, so one copy keeps the title from changing once the app mounts.
  metaNotFoundTitle: `${metaTitle} — Not Found`,
  metaNotFoundDescription: "Barnes Foundation Collection: Not Found",
};
