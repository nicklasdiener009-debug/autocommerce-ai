"use client"
import { useEffect } from "react"
import { forgetStaleCartAction } from "@/lib/actions"

/**
 * Cookies can only change in a server action. After a paid order, or when the
 * cart cookie points at a cart the backend no longer has, drop the cookie.
 */
export function ForgetStaleCart() {
  useEffect(() => {
    void forgetStaleCartAction()
  }, [])
  return null
}
