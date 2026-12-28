import React from "react";
import { SiteHeader } from "../SiteHeader/SiteHeader";
import SiteHtmlHelmetHead from "../SiteHtmlHelmetHead";
import HtmlClassManager from "../HtmlClassManager";
import Footer from "../Footer/Footer";
import {
  META_NOT_FOUND_TITLE,
  META_NOT_FOUND_DESCRIPTION,
} from "../../constants";
import "./notFound.scss";

export default class NotFound extends React.Component {
  getMetaTags() {
    return {
      title: META_NOT_FOUND_TITLE,
      description: META_NOT_FOUND_DESCRIPTION,
    };
  }

  render() {
    return (
      <div className="app app-not-found-page" id="not-found">
        <SiteHtmlHelmetHead metaTags={this.getMetaTags()} />
        <HtmlClassManager />
        <SiteHeader />
        {/* The toolkit's shopify-404 banner, as www.barnesfoundation.org uses: it tints the
            image itself, so white copy stays legible over an untouched source file. */}
        <main id="main-content" tabIndex={-1}>
          <div className="m-shopify-404">
            <div className="o-hero__inner">
              <div className="container m-shopify-404__container">
                <div className="m-shopify-404__copy">
                  <h1 className="font-beta m-shopify-404__title">
                    Don’t be afraid—you are definitely not lost
                  </h1>
                  <div className="m-shopify-404__summary">
                    <p>
                      The page you are looking for is not available. It may have
                      expired or moved. How about visiting our{" "}
                      <a href="/">collection homepage</a> or our{" "}
                      <a href="https://www.barnesfoundation.org/">main site</a>?
                    </p>
                  </div>
                </div>
              </div>
            </div>
            <img
              className="m-shopify-404__image"
              src="/images/404.jpg"
              alt=""
            />
          </div>
        </main>
        <Footer hasHours />
      </div>
    );
  }
}
