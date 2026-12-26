import { createContext, useContext } from 'react'

/**
 * Whether the view this is in is the one on screen. Views stay mounted when another one
 * is opened, so what redraws or polls all the time stops on this. True outside a view.
 */
export const ViewActiveContext = createContext(true)

export const useViewActive = (): boolean => useContext(ViewActiveContext)
